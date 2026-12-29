import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type AnimationEvent,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useAppPanel,
  Markdown,
  ThreadChat,
  useComposer,
  useRealtime,
  useRpc,
  type ExperimentalPanelController,
  type PluginContentScriptContext,
  type ExperimentalThreadActionTabProps,
  type ExperimentalOpenTabOptions,
} from "@get-bb/plugin-sdk/app";
import { PANEL_ACTION_ID, REALTIME_CHANNEL } from "./lib/constants";
import type {
  ItemSection,
  ItemView,
  RevisionView,
  rpcContract,
  StatusView,
  UpdatesMode,
  ViewState,
} from "./lib/contract";
import { diffWords, plainText } from "./lib/diff";
import "./app.css";

const PANEL_TITLE = "Always on";
const PANEL_TAB = {
  id: PANEL_ACTION_ID,
  context: { kind: "thread" },
  availability: "action",
} as const;
const SHOW_EVENT = "always-on-show";
const SECTIONS: ReadonlyArray<{ id: ItemSection; label: string }> = [
  { id: "needs-you", label: "Needs you" },
  { id: "worth-knowing", label: "Worth knowing" },
];
const ARCHIVE_PAGE = 300;

type PanelView = "items" | "listener";

function panelTab(threadId: string): ExperimentalOpenTabOptions {
  return { tab: PANEL_TAB, title: PANEL_TITLE, params: { threadId } };
}

function showPanel(
  panel: ExperimentalPanelController,
  threadId: string,
  view: PanelView,
) {
  panel.openTab(panelTab(threadId));
  window.dispatchEvent(
    new CustomEvent(SHOW_EVENT, { detail: { threadId, view } }),
  );
}

interface LegacyThreadHeaderActionProps {
  threadId: string;
  projectId: string;
  isCompactViewport: boolean;
}

interface LegacyThreadHeaderActionSlot {
  experimental_threadHeaderAction(registration: {
    id: string;
    title: string;
    component: ComponentType<LegacyThreadHeaderActionProps>;
  }): void;
}
const MARK_ICON = "AlwaysOnMark";

function AlwaysOnMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="5.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        opacity="0.55"
      />
      <circle cx="8" cy="8" r="2.3" fill="currentColor" />
      <circle cx="12" cy="4" r="1.9" fill="currentColor" />
    </svg>
  );
}

const ALIVE_ICON = "AlwaysOnAlive";
const STALLED_ICON = "AlwaysOnStalled";
const ROW_REFRESH_MS = 15_000;
const ROW_CHANGE_EVENT = "always-on-status-changed";

function joinSharedClock(event: AnimationEvent<HTMLElement>) {
  for (const animation of event.currentTarget.getAnimations())
    animation.startTime = 0;
}

function AliveIcon({ className }: { className?: string }) {
  return (
    <span
      className={`${className ?? ""} ao-mark-live`}
      onAnimationStart={joinSharedClock}
    >
      <AlwaysOnMark />
    </span>
  );
}

function StalledIcon({ className }: { className?: string }) {
  return <AlwaysOnMark className={`${className ?? ""} ao-mark-stalled`} />;
}

function rowStatusFor(state: ViewState) {
  if (state === "running")
    return { icon: ALIVE_ICON, label: "Always on: listening" };
  if (state === "crashing")
    return {
      icon: STALLED_ICON,
      label: "Always on: script keeps crashing",
      tone: "error" as const,
    };
  if (state === "starting" || state === "restarting" || state === "waiting") {
    return {
      icon: STALLED_ICON,
      label:
        state === "waiting"
          ? "Always on: waiting for its machine"
          : `Always on: ${state}`,
    };
  }
  return null;
}

async function callRpc(method: string, input: unknown): Promise<unknown> {
  const response = await fetch(
    `/api/v1/plugins/always-on/rpc/${encodeURIComponent(method)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    ok?: unknown;
    result?: unknown;
  } | null;
  if (!response.ok || body?.ok !== true)
    throw new Error(`always-on ${method} failed (HTTP ${response.status})`);
  return body.result;
}

function isStateList(
  value: unknown,
): value is Array<{ threadId: string; state: ViewState }> {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        typeof item.threadId === "string" &&
        typeof item.state === "string",
    )
  );
}

function mountRowMarks(context: PluginContentScriptContext) {
  const setStatus = context.experimental_setThreadRowStatus;
  if (!setStatus) return;
  let marked = new Set<string>();
  const refresh = async () => {
    let states: unknown;
    try {
      states = await callRpc("listStates", {});
    } catch {
      return;
    }
    if (!isStateList(states) || context.signal.aborted) return;
    const next = new Set<string>();
    for (const { threadId, state } of states) {
      const status = rowStatusFor(state);
      if (!status) continue;
      setStatus(threadId, status);
      next.add(threadId);
    }
    for (const threadId of marked)
      if (!next.has(threadId)) setStatus(threadId, null);
    marked = next;
  };
  void refresh();
  const timer = window.setInterval(() => void refresh(), ROW_REFRESH_MS);
  const onChange = () => void refresh();
  window.addEventListener(ROW_CHANGE_EVENT, onChange);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener(ROW_CHANGE_EVENT, onChange);
  };
}

function payloadThreadId(payload: unknown): string | null {
  if (payload === null || typeof payload !== "object") return null;
  const value = (payload as { threadId?: unknown }).threadId;
  return typeof value === "string" ? value : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ago(at: number | null): string {
  if (at === null) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86_400)} d ago`;
}

function when(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

function stateLabel(view: StatusView): string {
  const labels: Record<ViewState, string> = {
    off: "Off",
    paused: "Paused",
    waiting: `Waiting for ${view.machine?.name ?? "its machine"}`,
    starting: "Starting",
    running: "Listening",
    restarting: "Restarting",
    crashing: "Script keeps crashing",
  };
  return labels[view.state];
}

function useStatus(threadId: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [view, setView] = useState<StatusView | null>(null);
  const load = useCallback(async () => {
    try {
      setView(await rpc.call("status", { threadId }));
    } catch {
      setView(null);
    }
  }, [rpc, threadId]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useRealtime(
    REALTIME_CHANNEL,
    useCallback(
      (payload: unknown) => {
        if (payloadThreadId(payload) !== threadId) return;
        void load();
        window.dispatchEvent(new Event(ROW_CHANGE_EVENT));
      },
      [load, threadId],
    ),
  );
  return { view, setView, reload: load };
}

function keepsItems(view: StatusView): boolean {
  return view.state !== "off" && view.updates === "list";
}

function unseenTotal(view: StatusView): number {
  return view.items.new + view.items.updated + view.items.closed;
}

function HeaderAction({ threadId }: LegacyThreadHeaderActionProps) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const { view } = useStatus(threadId);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const on = view !== null && view.state !== "off";

  const open = async () => {
    if (opening) return;
    setOpening(true);
    setFailure(null);
    try {
      if (!on) await rpc.call("openSetup", { threadId });
      showPanel(
        panel,
        threadId,
        view && keepsItems(view) ? "items" : "listener",
      );
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setOpening(false);
    }
  };

  const title = failure
    ? `Always on could not open: ${failure}`
    : on
      ? `${stateLabel(view)} · ${view.description ?? ""}`
      : "Always on: keep this thread listening for events";
  return (
    <button
      type="button"
      className={`ao-chip ao-state-${view?.state ?? "off"}${on ? " ao-chip-on" : ""}`}
      title={title}
      aria-label={title}
      disabled={opening}
      onClick={() => void open()}
    >
      <Icon
        name={view?.state === "running" ? ALIVE_ICON : MARK_ICON}
        className="ao-chip-icon"
        aria-hidden
      />
    </button>
  );
}

function Details({
  summary,
  children,
}: {
  summary: string;
  children: ReactNode;
}) {
  return (
    <details className="ao-details">
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange(value: T): void;
}) {
  return (
    <div className="ao-choice" role="group" aria-label={label}>
      <span>{label}</span>
      <span className="ao-choice-options">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => {
              if (option.value !== value) onChange(option.value);
            }}
          >
            {option.label}
          </button>
        ))}
      </span>
    </div>
  );
}

const UPDATES_OPTIONS: ReadonlyArray<{ value: UpdatesMode; label: string }> = [
  { value: "chat", label: "In the thread" },
  { value: "list", label: "In a list" },
];
const STEER_OPTIONS = [
  { value: "steer", label: "Steer in" },
  { value: "wait", label: "Wait" },
] as const;

function StatusCard({
  view,
  onAction,
  onConfigure,
}: {
  view: StatusView;
  onConfigure(settings: { updates?: UpdatesMode; steer?: boolean }): void;
  onAction(method: "pause" | "resume" | "remove"): void;
}) {
  const meta = [
    view.machine ? `On ${view.machine.name}` : null,
    `last event ${ago(view.lastEventAt)}`,
    view.lastWake
      ? `last wake-up ${ago(view.lastWake.at)}${view.lastWake.attention ? " (needed you)" : ""}`
      : "no wake-ups yet",
    view.pendingEvents > 0 ? `${view.pendingEvents} waiting` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <section className="ao-card">
      <div className="ao-card-head">
        <span className={`ao-status ao-state-${view.state}`}>
          <span className="ao-dot" aria-hidden />
          {stateLabel(view)}
        </span>
        <span className="ao-actions">
          {view.state === "paused" ? (
            <button type="button" onClick={() => onAction("resume")}>
              <Icon name="Play" aria-hidden />
              Resume
            </button>
          ) : (
            <button type="button" onClick={() => onAction("pause")}>
              <Icon name="Pause" aria-hidden />
              Pause
            </button>
          )}
          <button type="button" onClick={() => onAction("remove")}>
            <Icon name="Trash2" aria-hidden />
            Turn off
          </button>
        </span>
      </div>
      <p className="ao-description">{view.description}</p>
      <p className="ao-meta">{meta}</p>
      {view.error ? <p className="ao-error">{view.error}</p> : null}
      <div className="ao-choices">
        <Choice
          label="Updates"
          value={view.updates}
          options={UPDATES_OPTIONS}
          onChange={(updates) => onConfigure({ updates })}
        />
        <Choice
          label="New events while working"
          value={view.steer ? "steer" : "wait"}
          options={STEER_OPTIONS}
          onChange={(value) => onConfigure({ steer: value === "steer" })}
        />
      </div>
      {view.recentEvents.length > 0 ? (
        <Details summary="Recent events">
          <ul className="ao-events">
            {view.recentEvents.map((event, index) => (
              <li key={`${event.at}-${index}`}>
                <time>
                  {new Date(event.at).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
                <span>{event.text}</span>
              </li>
            ))}
          </ul>
        </Details>
      ) : null}
      {view.stderrTail.length > 0 ? (
        <Details summary="Script output">
          <pre className="ao-pre">{view.stderrTail.join("\n")}</pre>
        </Details>
      ) : null}
      {view.script ? (
        <Details summary={`Script · ${view.script.name}`}>
          {view.script.content !== null ? (
            <pre className="ao-pre">{view.script.content}</pre>
          ) : (
            <p className="ao-meta">{view.script.location}</p>
          )}
        </Details>
      ) : null}
    </section>
  );
}

function isUnseen(item: ItemView): boolean {
  return item.seenRevision < item.revision;
}

function unseenTag(item: ItemView): string | null {
  if (!isUnseen(item)) return null;
  if (item.closedAt !== null) return "Closed";
  if (item.seenRevision === 0) return "New";
  return item.kind === "reopened" ? "Reopened" : "Updated";
}

function revisionLabel(revision: RevisionView): string {
  const verbs = {
    created: "Added",
    updated: "Updated",
    closed: "Closed",
    reopened: "Reopened",
  } as const;
  if (!revision.note) return verbs[revision.kind];
  return revision.kind === "updated"
    ? revision.note
    : `${verbs[revision.kind]}: ${revision.note}`;
}

function sectionLabel(section: ItemSection): string {
  return SECTIONS.find((entry) => entry.id === section)?.label ?? section;
}

function DiffText({ before, after }: { before: string; after: string }) {
  return (
    <span className="ao-diff">
      {diffWords(before, after).map((part, index) =>
        part.kind === "same" ? (
          <span key={index}>{part.text}</span>
        ) : part.kind === "added" ? (
          <ins key={index}>{part.text}</ins>
        ) : (
          <del key={index}>{part.text}</del>
        ),
      )}
    </span>
  );
}

function RevisionDiff({
  before,
  after,
}: {
  before: { section: ItemSection; title: string; body: string };
  after: { section: ItemSection; title: string; body: string };
}) {
  const titleChanged = before.title !== after.title;
  const sectionChanged = before.section !== after.section;
  const bodyChanged = before.body !== after.body;
  if (!titleChanged && !sectionChanged && !bodyChanged)
    return <p className="ao-diff-none">No text changes.</p>;
  return (
    <div className="ao-diff-block">
      {sectionChanged ? (
        <p className="ao-diff-note">Moved to {sectionLabel(after.section)}</p>
      ) : null}
      {titleChanged ? (
        <p className="ao-diff-title">
          <DiffText before={before.title} after={after.title} />
        </p>
      ) : null}
      {bodyChanged ? (
        <p className="ao-diff-body">
          <DiffText
            before={plainText(before.body)}
            after={plainText(after.body)}
          />
        </p>
      ) : null}
    </div>
  );
}

function ItemDetail({
  threadId,
  item,
  baseline,
}: {
  threadId: string;
  item: ItemView;
  baseline: number;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [history, setHistory] = useState<RevisionView[] | null>(null);
  const [showChanges, setShowChanges] = useState(true);
  const [openRevision, setOpenRevision] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    rpc
      .call("itemHistory", { threadId, key: item.key })
      .then((result) => {
        if (!cancelled) setHistory(result);
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, threadId, item.key, item.revision]);

  const lastSeen =
    baseline > 0 && baseline < item.revision
      ? (history?.find((revision) => revision.revision === baseline) ?? null)
      : null;
  return (
    <div className="ao-item-body">
      {lastSeen ? (
        <div className="ao-since-seen">
          <div className="ao-since-seen-head">
            <span>
              {showChanges ? "Changes since you last looked" : "Current text"}
            </span>
            <button
              type="button"
              onClick={() => setShowChanges((value) => !value)}
            >
              {showChanges ? "Show current" : "Show changes"}
            </button>
          </div>
          {showChanges ? (
            <RevisionDiff before={lastSeen} after={item} />
          ) : (
            <Markdown content={item.body} />
          )}
        </div>
      ) : item.body ? (
        <Markdown content={item.body} />
      ) : null}
      {history && history.length > 0 ? (
        <div className="ao-history">
          <div className="ao-history-head">History</div>
          <ol>
            {history.map((revision, index) => {
              const previous = history[index + 1] ?? null;
              const open = openRevision === revision.revision;
              return (
                <li
                  key={revision.revision}
                  data-new={revision.revision > baseline ? "true" : "false"}
                >
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() =>
                      setOpenRevision(open ? null : revision.revision)
                    }
                  >
                    <span className="ao-history-mark" aria-hidden />
                    <span className="ao-history-when">{when(revision.at)}</span>
                    <span className="ao-history-what">
                      {revisionLabel(revision)}
                    </span>
                  </button>
                  {open ? (
                    <div className="ao-history-detail">
                      {previous ? (
                        <RevisionDiff before={previous} after={revision} />
                      ) : revision.body ? (
                        <Markdown content={revision.body} />
                      ) : (
                        <p className="ao-diff-none">No details.</p>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

function ItemRow({
  threadId,
  item,
  baseline,
  expanded,
  onToggle,
}: {
  threadId: string;
  item: ItemView;
  baseline: number;
  expanded: boolean;
  onToggle(): void;
}) {
  const tag = unseenTag(item);
  const lead =
    item.closedAt !== null
      ? `Closed${item.note ? `: ${item.note}` : ""}`
      : (item.note ?? (item.kind === "created" ? "Added" : "Updated"));
  return (
    <div
      className="ao-item"
      data-open={expanded ? "true" : "false"}
      data-unseen={tag ? "true" : "false"}
    >
      <button
        type="button"
        className="ao-item-head"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="ao-item-dot" aria-hidden />
        <span className="ao-item-main">
          <span className="ao-item-title">{item.title}</span>
          <span className="ao-item-meta">
            {lead} · {ago(item.updatedAt)}
          </span>
        </span>
        {tag ? <span className="ao-item-tag">{tag}</span> : null}
      </button>
      {expanded ? (
        <ItemDetail threadId={threadId} item={item} baseline={baseline} />
      ) : null}
    </div>
  );
}

interface ItemsData {
  open: ItemView[];
  closed: ItemView[];
  archived: number;
  baselines: ReadonlyMap<string, number>;
}

function withSeen(
  items: ItemView[],
  seen: ReadonlyMap<string, number>,
): ItemView[] {
  return items.map((item) =>
    seen.has(item.key)
      ? {
          ...item,
          seenRevision: Math.max(item.seenRevision, seen.get(item.key) ?? 0),
        }
      : item,
  );
}

function ItemsView({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<ItemsData | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const baselines = useRef(new Map<string, number>());
  const closedThisVisit = useRef(new Map<string, ItemView>());
  const expandedKeys = useRef<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archive, setArchive] = useState<ItemView[] | null>(null);

  const markSeen = useCallback(
    async (items: readonly ItemView[]) => {
      const unseen = items.filter(isUnseen);
      if (unseen.length === 0) return;
      const seen = new Map(unseen.map((item) => [item.key, item.revision]));
      setData(
        (previous) =>
          previous && {
            ...previous,
            open: withSeen(previous.open, seen),
            closed: withSeen(previous.closed, seen),
          },
      );
      try {
        await rpc.call("markSeen", {
          threadId,
          items: unseen.map((item) => ({
            key: item.key,
            revision: item.revision,
          })),
        });
      } catch (error) {
        setFailure(errorText(error));
      }
    },
    [rpc, threadId],
  );

  const load = useCallback(async () => {
    try {
      const result = await rpc.call("items", { threadId });
      for (const item of [...result.open, ...result.closedUnseen]) {
        if (!baselines.current.has(item.key))
          baselines.current.set(item.key, item.seenRevision);
      }
      const shown = closedThisVisit.current;
      const unseenClosed = new Map(
        result.closedUnseen.map((item) => [item.key, item]),
      );
      for (const item of result.open) shown.delete(item.key);
      for (const [key, item] of shown)
        if (!unseenClosed.has(key))
          shown.set(key, { ...item, seenRevision: item.revision });
      for (const item of result.closedUnseen) shown.set(item.key, item);
      const closed = [...shown.values()].sort(
        (a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0),
      );
      setData({
        open: result.open,
        closed,
        archived: result.archived,
        baselines: new Map(baselines.current),
      });
      setFailure(null);
      if (document.visibilityState === "visible") {
        void markSeen(
          [...result.open, ...closed].filter((item) =>
            expandedKeys.current.has(item.key),
          ),
        );
      }
    } catch (error) {
      setFailure(errorText(error));
    }
  }, [rpc, threadId, markSeen]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime(
    REALTIME_CHANNEL,
    useCallback(
      (payload: unknown) => {
        if (payloadThreadId(payload) === threadId) void load();
      },
      [load, threadId],
    ),
  );

  useEffect(() => {
    if (!archiveOpen) return;
    let cancelled = false;
    rpc
      .call("archive", { threadId, limit: ARCHIVE_PAGE })
      .then((result) => {
        if (!cancelled) setArchive(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailure(errorText(error));
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, threadId, archiveOpen, data?.archived]);

  const toggle = (item: ItemView) => {
    const next = new Set(expandedKeys.current);
    if (next.has(item.key)) next.delete(item.key);
    else {
      next.add(item.key);
      void markSeen([item]);
    }
    expandedKeys.current = next;
    setExpanded(next);
  };

  if (data === null)
    return <div className="ao-empty">{failure ?? "Loading…"}</div>;
  const added = data.open.filter((item) => item.seenRevision === 0).length;
  const updated = data.open.filter(
    (item) => item.seenRevision > 0 && isUnseen(item),
  ).length;
  const closedCount = data.closed.filter(isUnseen).length;
  const summary = [
    added ? `${added} new` : null,
    updated ? `${updated} updated` : null,
    closedCount ? `${closedCount} closed` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const row = (item: ItemView) => (
    <ItemRow
      key={item.key}
      threadId={threadId}
      item={item}
      baseline={data.baselines.get(item.key) ?? item.seenRevision}
      expanded={expanded.has(item.key)}
      onToggle={() => toggle(item)}
    />
  );
  const closedKeys = new Set(data.closed.map((item) => item.key));
  const archived = archive?.filter((item) => !closedKeys.has(item.key)) ?? null;

  return (
    <div className="ao-items">
      {summary ? (
        <div className="ao-since">
          <span>
            <strong>Since you last looked:</strong> {summary}
          </span>
          <button
            type="button"
            onClick={() => void markSeen([...data.open, ...data.closed])}
          >
            Mark all seen
          </button>
        </div>
      ) : null}
      {failure ? <p className="ao-error">{failure}</p> : null}
      {SECTIONS.map(({ id, label }) => {
        const items = data.open.filter((item) => item.section === id);
        if (items.length === 0) return null;
        return (
          <section key={id} className="ao-section">
            <h3 className="ao-section-head">
              {label} <span>{items.length}</span>
            </h3>
            {items.map(row)}
          </section>
        );
      })}
      {data.closed.length > 0 ? (
        <section className="ao-section">
          <h3 className="ao-section-head">
            Closed since you last looked <span>{data.closed.length}</span>
          </h3>
          {data.closed.map(row)}
        </section>
      ) : null}
      {data.open.length === 0 && data.closed.length === 0 ? (
        <p className="ao-empty">
          Nothing open right now. New items show up here as the agent finds
          them.
        </p>
      ) : null}
      {data.archived > 0 ? (
        <section className="ao-section ao-archive">
          <button
            type="button"
            className="ao-archive-toggle"
            aria-expanded={archiveOpen}
            onClick={() => setArchiveOpen((value) => !value)}
          >
            <Icon name="Archive" aria-hidden />
            <span>Archive</span>
            <span className="ao-archive-count">{data.archived}</span>
            <Icon
              name="ChevronDown"
              className="ao-archive-chevron"
              aria-hidden
            />
          </button>
          {archiveOpen ? (
            archived === null ? (
              <p className="ao-empty">Loading…</p>
            ) : archived.length === 0 ? (
              <p className="ao-empty">
                Everything closed so far is listed above.
              </p>
            ) : (
              archived.map(row)
            )
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function ListenerView({
  threadId,
  view,
  setView,
  reload,
}: {
  threadId: string;
  view: StatusView;
  setView(view: StatusView): void;
  reload(): Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [failure, setFailure] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);

  const act = async (method: "pause" | "resume" | "remove") => {
    setFailure(null);
    try {
      setView(await rpc.call(method, { threadId }));
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const configure = async (settings: {
    updates?: UpdatesMode;
    steer?: boolean;
  }) => {
    setFailure(null);
    try {
      setView(await rpc.call("configure", { threadId, ...settings }));
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const openSetup = async () => {
    setFailure(null);
    try {
      await rpc.call("openSetup", { threadId });
      await reload();
      setFocusRequest((value) => value + 1);
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  return (
    <>
      {view.state !== "off" ? (
        <StatusCard
          view={view}
          onAction={(method) => void act(method)}
          onConfigure={(settings) => void configure(settings)}
        />
      ) : null}
      {failure ? <p className="ao-error ao-inset">{failure}</p> : null}
      {view.state === "off" && view.setupThreadId ? (
        <p className="ao-hint ao-inset">
          Describe what this thread should keep an eye on.
        </p>
      ) : null}
      {view.setupThreadId ? (
        <ThreadChat
          key={view.setupThreadId}
          threadId={view.setupThreadId}
          variant="compact"
          layout="contained"
          permissionPolicy="editable"
          focusRequest={focusRequest}
          className="ao-chat"
        />
      ) : (
        <div className="ao-setup">
          <button
            type="button"
            className="ao-primary"
            onClick={() => void openSetup()}
          >
            {view.state === "off"
              ? "Set up Always on"
              : "Change what it listens for"}
          </button>
        </div>
      )}
    </>
  );
}

function Panel({ threadId }: ExperimentalThreadActionTabProps) {
  const { view, setView, reload } = useStatus(threadId);
  const [chosen, setChosen] = useState<PanelView | null>(null);

  useEffect(() => {
    const onShow = (event: Event) => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      if (detail === null || typeof detail !== "object") return;
      const { threadId: target, view: requested } = detail as {
        threadId?: unknown;
        view?: unknown;
      };
      if (
        target === threadId &&
        (requested === "items" || requested === "listener")
      )
        setChosen(requested);
    };
    window.addEventListener(SHOW_EVENT, onShow);
    return () => window.removeEventListener(SHOW_EVENT, onShow);
  }, [threadId]);

  if (view === null) return <div className="ao-panel ao-empty">Loading…</div>;
  const tabs = keepsItems(view);
  const current: PanelView = tabs ? (chosen ?? "items") : "listener";
  const unseen = unseenTotal(view);
  return (
    <div className="ao-panel">
      {tabs ? (
        <div className="ao-tabs" role="tablist" aria-label="Always on">
          <button
            type="button"
            role="tab"
            aria-selected={current === "items"}
            onClick={() => setChosen("items")}
          >
            Items
            {unseen > 0 ? <span className="ao-tab-badge">{unseen}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={current === "listener"}
            onClick={() => setChosen("listener")}
          >
            <span className={`ao-tab-state ao-state-${view.state}`}>
              <span className="ao-dot" aria-hidden />
            </span>
            Listener
          </button>
        </div>
      ) : null}
      {current === "items" ? (
        <ItemsView threadId={threadId} />
      ) : (
        <ListenerView
          threadId={threadId}
          view={view}
          setView={setView}
          reload={reload}
        />
      )}
    </div>
  );
}

function ItemsStripForThread({ threadId }: { threadId: string }) {
  const panel = experimental_useAppPanel();
  const { view } = useStatus(threadId);
  if (!view || !keepsItems(view)) return null;
  const { open, new: added, updated, closed } = view.items;
  const unseen = [
    added ? `${added} new` : null,
    updated ? `${updated} updated` : null,
    closed ? `${closed} closed` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const problem = view.state === "running" ? null : stateLabel(view);
  return (
    <button
      type="button"
      className="ao-strip"
      data-unseen={unseen ? "true" : "false"}
      aria-label={`Always on: ${open} open items${unseen ? `, ${unseen}` : ""}. Open the Always on panel.`}
      onClick={() => showPanel(panel, threadId, "items")}
    >
      <Icon
        name={view.state === "running" ? ALIVE_ICON : STALLED_ICON}
        className="ao-strip-mark"
        aria-hidden
      />
      <span className="ao-strip-kind">Always on</span>
      <span className="ao-strip-count">
        {open === 1 ? "1 item" : `${open} items`}
      </span>
      {unseen ? (
        <span className="ao-strip-new">{unseen}</span>
      ) : (
        <span className="ao-strip-quiet">all seen</span>
      )}
      {problem ? <span className="ao-strip-problem">{problem}</span> : null}
      <Icon name="ChevronRight" className="ao-strip-chevron" aria-hidden />
    </button>
  );
}

function ItemsStrip() {
  const { scope } = useComposer();
  if (scope.kind !== "thread") return null;
  return <ItemsStripForThread key={scope.threadId} threadId={scope.threadId} />;
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: MARK_ICON, component: AlwaysOnMark });
  app.experimental_icons.register({ name: ALIVE_ICON, component: AliveIcon });
  app.experimental_icons.register({
    name: STALLED_ICON,
    component: StalledIcon,
  });
  app.contentScripts.register({
    id: "always-on-row-marks",
    mount: mountRowMarks,
  });
  app.composer.customize({
    id: "always-on-items",
    scopes: ["thread"],
    banners: [{ id: "items", chrome: "bare", component: ItemsStrip }],
  });
  (
    app.slots as typeof app.slots & LegacyThreadHeaderActionSlot
  ).experimental_threadHeaderAction({
    id: "always-on",
    title: PANEL_TITLE,
    component: HeaderAction,
  });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: PANEL_ACTION_ID,
    title: PANEL_TITLE,
    icon: MARK_ICON,
    component: Panel,
    layout: "flush",
    run: ({ threadId, panel }) => {
      panel.openTab(panelTab(threadId));
    },
  });
});
