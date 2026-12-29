import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  definePluginApp,
  useBbNavigate,
  useComposer,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract, UiTodoNodeDto } from "./src/rpc";
import { REALTIME_CHANNEL } from "./src/constants";
import "./app.css";

const PLUGIN_ID = "todo";
const GOAL_PLUGIN_ID = "session-goal";
const EXPANDED_STORAGE_KEY = "bb-plugin-tracker:expanded";

interface UiCounts {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
  cancelled: number;
  blocked: number;
  ready: number;
}

interface UiSnapshot {
  threadId: string;
  updatedAt: number;
  counts: UiCounts;
  tree: UiTodoNodeDto[];
}

interface UiGoal {
  text: string;
  successCriteria: Array<{ text: string; done: boolean }>;
  status: "active" | "complete" | "blocked" | "paused";
  evidence: string | null;
  blockedReason: string | null;
  source: "plugin" | "native";
  nativeStatus: string | null;
  continuationCount: number;
  createdAt: number;
  updatedAt: number;
}

interface UnifiedTrackerSnapshot {
  todos: UiSnapshot | null;
  goal: UiGoal | null;
  goalError: string | null;
}

function payloadThreadId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const threadId = (payload as { threadId?: unknown }).threadId;
  return typeof threadId === "string" ? threadId : null;
}

function readStoredExpanded(): boolean {
  try {
    return sessionStorage.getItem(EXPANDED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStoredExpanded(expanded: boolean) {
  try {
    sessionStorage.setItem(EXPANDED_STORAGE_KEY, expanded ? "1" : "0");
  } catch {
  }
}

function flattenTree(nodes: UiTodoNodeDto[]): UiTodoNodeDto[] {
  const out: UiTodoNodeDto[] = [];
  const walk = (list: UiTodoNodeDto[]) => {
    for (const node of list) {
      out.push(node);
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

function glyph(status: string): string {
  if (status === "completed") return "✓";
  if (status === "in_progress") return "●";
  if (status === "cancelled") return "–";
  if (status === "blocked") return "!";
  return "○";
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="tracker-chevron" data-open={open ? "true" : "false"} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.5 6.25 8 9.75l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TargetGlyph() {
  return (
    <svg className="tracker-target" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="8" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="8" cy="8" r="0.75" fill="currentColor" />
    </svg>
  );
}

function CriterionGlyph({ done }: { done: boolean }) {
  return <span className="tracker-check" data-done={done ? "true" : "false"}>{done ? "✓" : ""}</span>;
}

function goalStatusLabel(status: UiGoal["status"]): string {
  if (status === "complete") return "Done";
  if (status === "paused") return "Paused";
  if (status === "blocked") return "Blocked";
  return "Active";
}

function TodoRows({ nodes }: { nodes: UiTodoNodeDto[] }) {
  const navigate = useBbNavigate();
  return (
    <ul className="tracker-todo-list" role="list">
      {flattenTree(nodes).map((node) => {
        const meta: string[] = [];
        if (node.assigneeRole && node.assigneeRole !== "self") {
          meta.push(`@${node.assigneeLabel?.trim() || node.assigneeRole}`);
        }
        if (node.waitingOn.length > 0) meta.push(`blocked by ${node.waitingOn.join(", ")}`);
        else if (node.dependsOn.length > 0 && node.effectiveStatus !== "completed") meta.push(`after ${node.dependsOn.join(", ")}`);
        if (node.requires.length > 0) meta.push(`requires ${node.requires.join(", ")}`);
        return (
          <li key={node.id} className="tracker-todo-row" data-status={node.effectiveStatus} style={{ paddingLeft: `${0.3 + node.depth * 0.75}rem` }}>
            <span className="tracker-todo-glyph" aria-hidden="true">{glyph(node.effectiveStatus)}</span>
            <span className="tracker-todo-main">
              <span className="tracker-todo-text">{node.displayText}</span>
              {meta.length > 0 ? <span className="tracker-todo-meta">{meta.join(" · ")}</span> : null}
            </span>
            {node.assigneeThreadId ? (
              <button type="button" className="tracker-agent-link" aria-label={`Open assigned agent thread for ${node.id}`} onClick={() => navigate.toThread(node.assigneeThreadId!)}>
                agent
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

async function callPluginRpc<T>(pluginId: string, method: string, input: unknown): Promise<T> {
  const response = await fetch(`/api/v1/plugins/${pluginId}/rpc/${encodeURIComponent(method)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input ?? null),
  });
  const body = (await response.json().catch(() => null)) as {
    ok?: unknown;
    result?: unknown;
    error?: { message?: unknown } | unknown;
  } | null;
  if (!response.ok || body?.ok !== true) {
    const message =
      typeof body?.error === "object" && body.error !== null && typeof (body.error as { message?: unknown }).message === "string"
        ? String((body.error as { message: string }).message)
        : `Could not run ${method}.`;
    throw new Error(message);
  }
  return body.result as T;
}

function UnifiedTrackerForThread({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const previousConnection = useRef(connection);
  const [snapshot, setSnapshot] = useState<UnifiedTrackerSnapshot | null>(null);
  const [expanded, setExpanded] = useState(readStoredExpanded);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");

  const load = useCallback(async () => {
    try {
      const result = await rpc.call("getUnifiedTracker", { threadId });
      setSnapshot(result as UnifiedTrackerSnapshot);
      setError(result.goalError);
    } catch {
    }
  }, [rpc, threadId]);

  useEffect(() => { void load(); }, [load]);
  useRealtime(
    REALTIME_CHANNEL,
    useCallback((payload) => {
      if (payloadThreadId(payload) === threadId) void load();
    }, [load, threadId]),
  );
  useEffect(() => {
    const reconnected = connection === "connected" && previousConnection.current !== "connected";
    previousConnection.current = connection;
    if (reconnected) void load();
  }, [connection, load]);
  useEffect(() => { writeStoredExpanded(expanded); }, [expanded]);

  const goal = snapshot?.goal ?? null;
  const todos = snapshot?.todos ?? null;
  const preview = useMemo(() => {
    if (!todos) return "";
    const flat = flattenTree(todos.tree);
    return (
      flat.find((node) => node.effectiveStatus === "in_progress") ??
      flat.find((node) => node.effectiveStatus === "pending") ??
      flat.find((node) => node.effectiveStatus === "blocked") ??
      flat[0]
    )?.displayText ?? "";
  }, [todos]);

  if (!goal && (!todos || todos.counts.total === 0)) return null;

  const title = goal?.text || preview || "Todos";
  const todoSummary = todos ? `${todos.counts.completed}/${todos.counts.total}` : null;
  const doneCriteria = goal?.successCriteria.filter((criterion) => criterion.done).length ?? 0;

  async function runGoal(method: string, input: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await callPluginRpc(GOAL_PLUGIN_ID, method, { threadId, ...input });
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not update the goal.");
    } finally {
      setBusy(false);
    }
  }

  async function saveGoal(event: FormEvent) {
    event.preventDefault();
    const text = draftText.trim();
    if (!goal || !text || text === goal.text) {
      setEditing(false);
      return;
    }
    await runGoal("updateGoal", { text });
    setEditing(false);
  }

  return (
    <section className="tracker-card" data-open={expanded ? "true" : "false"} data-busy={busy ? "true" : "false"} aria-label="Goal and todos">
      <div className="tracker-header-row">
        <button type="button" className="tracker-header" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          <span className="tracker-kind">{goal ? <TargetGlyph /> : <span className="tracker-list-glyph">✓</span>}{goal ? "Goal" : "Todo"}</span>
          {goal ? <span className="tracker-status" data-status={goal.status}>{goalStatusLabel(goal.status)}</span> : null}
          <span className="tracker-title">{title}</span>
          {goal && goal.successCriteria.length > 0 ? <span className="tracker-count">{doneCriteria}/{goal.successCriteria.length}</span> : null}
          {todoSummary ? <span className="tracker-count">{todoSummary}</span> : null}
          <Chevron open={expanded} />
        </button>
      </div>
      <div className="tracker-body" data-open={expanded ? "true" : "false"}>
        <div className="tracker-body-inner">
          {goal ? (
            <div className="tracker-goal-section">
              {editing ? (
                <form className="tracker-edit" onSubmit={(event) => void saveGoal(event)}>
                  <textarea value={draftText} onChange={(event) => setDraftText(event.target.value)} aria-label="Goal text" rows={2} autoFocus />
                  <div className="tracker-actions"><button type="submit" disabled={busy}>Save</button><button type="button" onClick={() => setEditing(false)}>Cancel</button></div>
                </form>
              ) : null}
              {goal.successCriteria.length > 0 ? (
                <div className="tracker-section-block">
                  <div className="tracker-section-label">Checks</div>
                  <ul className="tracker-criteria" role="list">
                    {goal.successCriteria.map((criterion) => (
                      <li key={criterion.text}>
                        <button type="button" disabled={busy || goal.status === "complete"} data-done={criterion.done ? "true" : "false"} onClick={() => void runGoal("toggleCriterion", { text: criterion.text })}>
                          <CriterionGlyph done={criterion.done} /><span>{criterion.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="tracker-actions">
                {goal.status === "paused" || goal.status === "blocked" ? <button type="button" disabled={busy} onClick={() => void runGoal("resumeGoal", {})}>Resume</button> : null}
                {goal.status === "active" ? <button type="button" disabled={busy} onClick={() => void runGoal("pauseGoal", {})}>Pause</button> : null}
                {goal.status !== "complete" ? <button type="button" disabled={busy} onClick={() => void runGoal("completeGoal", {})}>Done</button> : null}
                <button type="button" disabled={busy} onClick={() => { setDraftText(goal.text); setEditing(true); }}>Edit</button>
                <button type="button" disabled={busy} onClick={() => void runGoal("dismissGoal", {})}>Dismiss</button>
              </div>
            </div>
          ) : null}
          {todos && todos.counts.total > 0 ? (
            <div className="tracker-section-block" data-divided={goal ? "true" : "false"}>
              <div className="tracker-section-label">Steps <span>{todos.counts.completed}/{todos.counts.total}</span></div>
              <TodoRows nodes={todos.tree} />
            </div>
          ) : null}
          {error ? <div className="tracker-error" role="status">{error}</div> : null}
        </div>
      </div>
    </section>
  );
}

function UnifiedTracker() {
  const { scope } = useComposer();
  if (scope.kind !== "thread") return null;
  return <UnifiedTrackerForThread key={scope.threadId} threadId={scope.threadId} />;
}

type OpenSummary = {
  threadId: string;
  total: number;
  completed: number;
  open: number;
  inProgress: number;
  blocked: number;
  ready: number;
  runningAgents: number;
};

const TODOS_CHANGED_EVENT = "bb-todo-summaries-changed";

function TodoSummaryRealtimeBridge() {
  const connection = useRealtimeConnectionState();
  const previousConnection = useRef(connection);
  useRealtime(REALTIME_CHANNEL, useCallback(() => {
    window.dispatchEvent(new Event(TODOS_CHANGED_EVENT));
  }, []));
  useEffect(() => {
    const reconnected = connection === "connected" && previousConnection.current !== "connected";
    previousConnection.current = connection;
    if (reconnected) window.dispatchEvent(new Event(TODOS_CHANGED_EVENT));
  }, [connection]);
  return null;
}

function mountSidebarTodoPills(args: {
  signal: AbortSignal;
  setThreadRowStatus?: ((threadId: string, status: { icon: string; label: string; tone?: "default" | "running" | "success" | "error" } | null) => void) | undefined;
}) {
  const { signal, setThreadRowStatus } = args;
  if (!setThreadRowStatus) return () => undefined;
  const tracked = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;

  const apply = (summaries: OpenSummary[]) => {
    const nextIds = new Set(summaries.map((summary) => summary.threadId));
    for (const threadId of tracked) {
      if (!nextIds.has(threadId)) {
        setThreadRowStatus(threadId, null);
        tracked.delete(threadId);
      }
    }
    for (const summary of summaries) {
      const tone = summary.inProgress > 0 || summary.runningAgents > 0 ? "running" : summary.blocked > 0 ? "error" : "default";
      setThreadRowStatus(summary.threadId, { icon: "ListTodo", label: `${summary.completed}/${summary.total} todos`, tone });
      tracked.add(summary.threadId);
    }
  };

  const refresh = async () => {
    if (signal.aborted || inFlight) return;
    inFlight = true;
    try {
      const result = await callPluginRpc<{ summaries?: OpenSummary[] }>(PLUGIN_ID, "listOpenSummaries", null);
      apply(Array.isArray(result.summaries) ? result.summaries : []);
    } catch {
    } finally {
      inFlight = false;
    }
  };

  let stale = false;
  const runRefresh = () => {
    void refresh().finally(() => {
      if (!stale) return;
      stale = false;
      refreshCoalesced();
    });
  };
  const refreshCoalesced = () => {
    if (signal.aborted) return;
    if (inFlight) {
      stale = true;
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      runRefresh();
    }, 150);
  };
  runRefresh();
  const onVisibility = () => { if (document.visibilityState === "visible") refreshCoalesced(); };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener(TODOS_CHANGED_EVENT, refreshCoalesced);

  const dispose = () => {
    if (timer) clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener(TODOS_CHANGED_EVENT, refreshCoalesced);
    for (const threadId of tracked) setThreadRowStatus(threadId, null);
    tracked.clear();
  };
  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "goal-todo-tracker",
    scopes: ["thread"],
    banners: [{ id: "tracker-card", chrome: "bare", component: UnifiedTracker }],
  });
  app.slots.experimental_appOverlay({ id: "todo-summary-realtime", component: TodoSummaryRealtimeBridge });
  app.contentScripts.register({
    id: "sidebar-todo-pills",
    mount({ signal, experimental_setThreadRowStatus }) {
      return mountSidebarTodoPills({ signal, setThreadRowStatus: experimental_setThreadRowStatus });
    },
  });
});
