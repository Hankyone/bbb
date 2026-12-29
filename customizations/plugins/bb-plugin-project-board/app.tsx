import {
  definePluginApp,
  useBbNavigate,
  useRpc,
  type PluginRpcClient,
} from "@get-bb/plugin-sdk/app";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@bb/shared-ui/dropdown-menu";
import { Icon, type BuiltinIconName } from "@bb/shared-ui/icon";
import {
  projectBoardRpcContract,
  type Machine,
  type ProjectCard,
  type ProjectGit,
  type ProjectLocation,
  type ProjectPriority,
  type RecentThread,
  type RemovalPlan,
  type SyncStep,
} from "./lib/contract";
import { createProjectIconBatcher } from "@bb-private/project-icon/projectIconBatch";
import { sortCards } from "./lib/sort";
import {
  locationAction,
  needsSync,
  remoteLabel,
  type LocationAction,
} from "./lib/sync";
import "./app.css";

function compactCount(value: number): string {
  if (value >= 1_000_000)
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(value);
}

function countOf(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

const ICON_TTL_MS = 15 * 60 * 1000;
const loadedIcons = new Map<string, { at: number; src: string | null }>();
const batchProjectIcon = createProjectIconBatcher();
const iconRequests = new Map<string, Promise<string | null>>();

function loadIcon(
  rpc: PluginRpcClient<typeof projectBoardRpcContract>,
  projectId: string,
): Promise<string | null> {
  const loaded = loadedIcons.get(projectId);
  if (loaded && Date.now() - loaded.at < ICON_TTL_MS)
    return Promise.resolve(loaded.src);
  const pending = iconRequests.get(projectId);
  if (pending) return pending;
  const work = batchProjectIcon(
    projectId,
    async (projectIds) => (await rpc.call("icons", { projectIds })).icons,
  )
    .then(
      (src) => {
        loadedIcons.set(projectId, { at: Date.now(), src });
        return src;
      },
      () => loaded?.src ?? null,
    )
    .finally(() => iconRequests.delete(projectId));
  iconRequests.set(projectId, work);
  return work;
}

function ProjectIcon({ card }: { card: ProjectCard }) {
  const rpc = useRpc<typeof projectBoardRpcContract>();
  const [src, setSrc] = useState(() => loadedIcons.get(card.id)?.src ?? null);
  useEffect(() => {
    let cancelled = false;
    void loadIcon(rpc, card.id).then((next) => {
      if (!cancelled) setSrc(next);
    });
    return () => {
      cancelled = true;
    };
  }, [rpc, card.id]);
  if (src) {
    return (
      <img
        className="project-board-icon"
        src={src}
        loading="lazy"
        alt=""
        onError={() => setSrc(null)}
        data-t3-project-icon=""
        data-t3-project-id={card.id}
      />
    );
  }
  const initial = card.name.trim().slice(0, 1).toUpperCase();
  return (
    <span aria-hidden className="project-board-icon project-board-icon-letter">
      {initial || "?"}
    </span>
  );
}

const DEFAULT_BRANCHES = new Set(["main", "master"]);
const SYNC_CONCURRENCY = 3;
const AUTO_REFRESH_MS = 60_000;

function relativeTime(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: days > 300 ? "numeric" : undefined,
  });
}

function remoteWebUrl(remote: string | null): string | null {
  if (!remote) return null;
  const scp = /^[\w.-]+@([^:/]+):(.+)$/.exec(remote);
  const url = scp
    ? `https://${scp[1]}/${scp[2]}`
    : remote.replace(/^(ssh|git):\/\/(?:[^@/]+@)?/, "https://");
  if (!/^https?:\/\//.test(url)) return null;
  return url.replace(/\/\/[^@/]+@/, "//").replace(/\.git$/, "");
}

function platformIcon(platform: Machine["platform"]): BuiltinIconName {
  if (platform === "darwin") return "AppleLogo";
  if (platform === "win32") return "WindowsLogo";
  if (platform === "linux" || platform === "wsl") return "LinuxLogo";
  return "Computer";
}

function lineChanges(location: ProjectLocation): string {
  const parts: string[] = [];
  if (location.insertions > 0)
    parts.push(`+${compactCount(location.insertions)}`);
  if (location.deletions > 0)
    parts.push(`−${compactCount(location.deletions)}`);
  return parts.length > 0 ? parts.join(" ") : countOf(location.dirty, "file");
}

function actionText(action: LocationAction, location: ProjectLocation): string {
  if (action.kind === "commit") return `Commit ${lineChanges(location)}`;
  if (action.kind === "push") return `Push ↑${action.count}`;
  if (action.kind === "pull") return `Pull ↓${action.count}`;
  if (action.kind === "publish") return "Publish";
  return `Merge ↑${location.ahead} ↓${location.behind}`;
}

function actionHint(
  action: LocationAction,
  location: ProjectLocation,
  remote: string,
): string {
  const where = location.hostName;
  if (action.kind === "commit") {
    const then = !location.remote
      ? ""
      : location.upstream
        ? ` and push to ${remote}`
        : ` and publish the branch to ${remote}`;
    const first =
      location.behind > 0 && location.ahead === 0
        ? `Pull ${countOf(location.behind, "commit")}, then commit`
        : "Commit";
    return `${first} ${countOf(location.dirty, "changed file")} on ${where}${then}`;
  }
  if (action.kind === "push")
    return `Push ${countOf(action.count, "commit")} from ${where} to ${remote}`;
  if (action.kind === "pull")
    return `Pull ${countOf(action.count, "commit")} from ${remote} onto ${where}`;
  if (action.kind === "publish")
    return `This branch is only on ${where}. Publish it to ${remote}`;
  return `${where} and ${remote} both have new commits. Merge ${countOf(location.behind, "commit")} from ${remote} into ${where}, then push. Stops without changes if files conflict`;
}

function cellDetails(location: ProjectLocation): string {
  const lines = [`${location.hostName}: ${location.path}`];
  if (location.git === "ok") {
    lines.push(`Branch ${location.branch ?? "detached"}`);
    if (location.dirty > 0)
      lines.push(
        `${countOf(location.dirty, "changed file")} (+${location.insertions} −${location.deletions})`,
      );
    if (location.ahead > 0)
      lines.push(`${countOf(location.ahead, "commit")} not on the remote yet`);
    if (location.behind > 0)
      lines.push(`${countOf(location.behind, "commit")} on the remote to pull`);
    if (!location.upstream)
      lines.push(
        location.remote
          ? "This branch is not on the remote"
          : "No remote, so this copy is local only",
      );
    else if (location.dirty + location.ahead + location.behind === 0)
      lines.push("In sync with the remote");
  }
  if (location.offline)
    lines.push("Machine offline, showing the last known state");
  return lines.join("\n");
}

function MachineCell({
  location,
  remote,
  busy,
  locked,
  onSync,
}: {
  location: ProjectLocation | undefined;
  remote: string;
  busy: boolean;
  locked: boolean;
  onSync: (merge: boolean) => void;
}) {
  if (!location) return <span className="project-board-cell" />;
  const details = cellDetails(location);
  if (location.git !== "ok") {
    const text =
      location.git === "unknown"
        ? location.offline
          ? "offline"
          : "…"
        : location.git === "missing"
          ? "missing"
          : "no git";
    return (
      <span className="project-board-cell" data-state="idle" title={details}>
        {text}
      </span>
    );
  }
  const branch =
    location.branch && !DEFAULT_BRANCHES.has(location.branch) ? (
      <span className="project-board-branch">{location.branch}</span>
    ) : null;
  const action = locationAction(location);
  if (!action)
    return (
      <span
        className="project-board-cell"
        data-state={location.upstream ? "synced" : "idle"}
        data-offline={location.offline || undefined}
        title={details}
      >
        <span>{location.upstream ? "✓" : "local only"}</span>
        {branch}
      </span>
    );
  return (
    <span
      className="project-board-cell"
      data-state={action.kind}
      data-offline={location.offline || undefined}
    >
      <button
        type="button"
        className="project-board-action"
        data-kind={action.kind}
        title={`${actionHint(action, location, remote)}\n\n${details}`}
        disabled={busy || locked || location.offline}
        onClick={() => onSync(action.kind === "merge")}
      >
        {busy ? "Syncing…" : actionText(action, location)}
      </button>
      {branch}
    </span>
  );
}

function RemoteCell({ card, now }: { card: ProjectCard; now: number }) {
  const latest = card.locations.reduce<ProjectLocation | null>(
    (best, location) =>
      location.git === "ok" &&
      location.upstreamAt !== null &&
      (!best || location.upstreamAt > (best.upstreamAt ?? 0))
        ? location
        : best,
    null,
  );
  const url = remoteWebUrl(card.remote);
  if (card.remote === null && !card.locations.some((place) => place.remote))
    return (
      <span className="project-board-cell project-board-remote" data-state="idle">
        no remote
      </span>
    );
  const text =
    latest?.upstreamAt != null
      ? relativeTime(latest.upstreamAt, now)
      : "not published";
  const title = [
    latest
      ? `${remoteLabel(card.remote)} · ${latest.branch ?? "detached"}`
      : remoteLabel(card.remote),
    latest?.upstreamSubject ? `Latest commit: ${latest.upstreamSubject}` : null,
    latest?.upstreamAt
      ? `Updated ${new Date(latest.upstreamAt).toLocaleString()}`
      : null,
    url ?? card.remote,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className="project-board-cell project-board-remote" title={title}>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer">
          {text}
        </a>
      ) : (
        text
      )}
    </span>
  );
}

function describeSteps(steps: readonly SyncStep[]): string {
  const byHost = new Map<string, string[]>();
  for (const step of steps) {
    const words =
      step.action === "commit"
        ? step.message
          ? `committed “${step.message}”`
          : "committed"
        : step.action === "pull"
          ? "pulled"
          : step.action === "merge"
            ? "merged"
            : step.action === "push"
              ? "pushed"
              : "published the branch";
    byHost.set(step.hostName, [...(byHost.get(step.hostName) ?? []), words]);
  }
  return [...byHost]
    .map(([hostName, words]) => `${hostName} ${words.join(", ")}`)
    .join("; ");
}

function RecentThreads({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const rpc = useRpc<typeof projectBoardRpcContract>();
  const navigate = useBbNavigate();
  const [threads, setThreads] = useState<RecentThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setThreads(null);
    void rpc
      .call("recentThreads", { projectId })
      .then((result) => {
        if (!cancelled) setThreads(result.threads);
      })
      .catch((next) => {
        if (!cancelled)
          setError(next instanceof Error ? next.message : String(next));
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, attempt]);

  return (
    <div
      className="project-board-recent"
      id={`project-board-recent-${projectId}`}
      role="region"
      aria-label={`Recent threads in ${projectName}`}
    >
      {error ? (
        <div role="alert">
          Could not load threads.{" "}
          <button
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Retry
          </button>
        </div>
      ) : threads === null ? (
        <div role="status">Loading threads…</div>
      ) : threads.length === 0 ? (
        <div>No threads yet</div>
      ) : (
        threads.map((thread) => (
          <button
            key={thread.id}
            type="button"
            className="project-board-thread"
            onClick={() => navigate.toThread(thread.id)}
          >
            <span className="project-board-thread-title">{thread.title}</span>
            {thread.archived ? <span>Archived</span> : null}
            <time dateTime={new Date(thread.updatedAt).toISOString()}>
              {new Date(thread.updatedAt).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
            </time>
          </button>
        ))
      )}
    </div>
  );
}

function ArchiveProject({
  card,
  onCancel,
  onArchived,
}: {
  card: ProjectCard;
  onCancel: () => void;
  onArchived: (archivedThreads: number) => void;
}) {
  const rpc = useRpc<typeof projectBoardRpcContract>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const archive = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await rpc.call("archive", { projectId: card.id });
      onArchived(result.archivedThreads);
    } catch (next) {
      setError(next instanceof Error ? next.message : String(next));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="project-board-remove project-board-archive"
      role="region"
      aria-label={`Archive ${card.name}`}
    >
      <p>
        Archives every thread in {card.name} and hides the project. Nothing is
        deleted. Show the project again to bring it back; its threads stay
        archived until you restore them.
      </p>
      {error ? <div role="alert">{error}</div> : null}
      <div className="project-board-remove-actions">
        <button type="button" disabled={busy} onClick={() => void archive()}>
          {busy ? "Archiving…" : "Archive project"}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function RemoveProject({
  card,
  onCancel,
  onRemoved,
}: {
  card: ProjectCard;
  onCancel: () => void;
  onRemoved: () => void;
}) {
  const rpc = useRpc<typeof projectBoardRpcContract>();
  const [plan, setPlan] = useState<RemovalPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setPlan(null);
    setError(null);
    void rpc
      .call("removalPlan", { projectId: card.id })
      .then((result) => {
        if (!cancelled) setPlan(result);
      })
      .catch((next) => {
        if (!cancelled)
          setError(next instanceof Error ? next.message : String(next));
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, card.id, attempt]);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await rpc.call("remove", { projectId: card.id });
      if (result.ok) onRemoved();
      else setError(result.error);
    } catch (next) {
      setError(next instanceof Error ? next.message : String(next));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="project-board-remove"
      role="region"
      aria-label={`Delete ${card.name}`}
    >
      <p>
        This permanently deletes {card.name} and all its threads from bb. They
        cannot be restored. Each machine's folder goes to its Trash, and the
        remote repository stays. To keep the threads, archive the project
        instead.
      </p>
      {plan === null && !error ? (
        <div role="status">Checking each machine…</div>
      ) : null}
      {plan ? (
        <ul>
          {plan.locations.map((location) => (
            <li
              key={`${location.hostId}:${location.path}`}
              data-status={location.status}
            >
              <strong>{location.hostName}</strong>
              <span className="project-board-remove-path">{location.path}</span>
              <span>{location.detail}</span>
            </li>
          ))}
          {plan.locations.length === 0 ? <li>No folders on any machine</li> : null}
        </ul>
      ) : null}
      {plan && !plan.canTrash ? (
        <p>Commit and push the unsaved work first, then check again.</p>
      ) : null}
      {error ? <div role="alert">{error}</div> : null}
      <div className="project-board-remove-actions">
        <button
          type="button"
          className="project-board-danger"
          disabled={busy || !plan?.canTrash}
          onClick={() => void remove()}
        >
          {busy ? "Deleting…" : "Delete project and threads permanently"}
        </button>
        {plan && !plan.canTrash ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => setAttempt((value) => value + 1)}
          >
            Check again
          </button>
        ) : null}
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function PriorityChoice({
  checked,
  disabled,
  onSelect,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenuItem
      role="menuitemradio"
      aria-checked={checked}
      disabled={disabled}
      onSelect={onSelect}
    >
      <span className="flex-1">{children}</span>
      <Icon
        name="Check"
        className={checked ? "size-3.5" : "size-3.5 opacity-0"}
        aria-hidden
      />
    </DropdownMenuItem>
  );
}

function ProjectMenu({
  card,
  saving,
  onPriority,
  onHidden,
  onRecent,
  onArchive,
  onRemove,
  children,
}: {
  card: ProjectCard;
  saving: boolean;
  onPriority: (priority: ProjectPriority) => void;
  onHidden: (hidden: boolean) => void;
  onRecent: () => void;
  onArchive: () => void;
  onRemove: () => void;
  children: ReactNode;
}) {
  const navigate = useBbNavigate();
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <div
        className="project-board-row"
        data-priority={card.priority}
        data-hidden={card.hidden || undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            className="project-board-star"
            type="button"
            title={`Actions for ${card.name}`}
            aria-label={`Actions for ${card.name}`}
          >
            {card.hidden ? (
              <Icon name="EyeOff" className="size-3.5 mx-auto" />
            ) : (
              <span aria-hidden>
                {card.priority === 2 ? "★★" : card.priority === 1 ? "★" : "☆"}
              </span>
            )}
          </button>
        </DropdownMenuTrigger>
        {children}
      </div>
      <DropdownMenuContent
        align="start"
        mobileTitle={card.name}
        aria-label={`Actions for ${card.name}`}
        onPointerUpCapture={(event) => {
          if (event.button !== 0) event.preventDefault();
        }}
      >
        <div role="group" aria-label="Project visibility and priority">
          <PriorityChoice
            checked={!card.hidden && card.priority === 0}
            disabled={saving}
            onSelect={() =>
              card.kind === "personal" ? onHidden(false) : onPriority(0)
            }
          >
            No star
          </PriorityChoice>
          {card.kind === "standard" ? (
            <>
              <PriorityChoice
                checked={!card.hidden && card.priority === 1}
                disabled={saving}
                onSelect={() => onPriority(1)}
              >
                One star
              </PriorityChoice>
              <PriorityChoice
                checked={!card.hidden && card.priority === 2}
                disabled={saving}
                onSelect={() => onPriority(2)}
              >
                Two stars
              </PriorityChoice>
            </>
          ) : null}
          <PriorityChoice
            checked={card.hidden}
            disabled={saving}
            onSelect={() => onHidden(true)}
          >
            Hidden
          </PriorityChoice>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() =>
            navigate.toCompose({ projectId: card.id, focusPrompt: true })
          }
        >
          New thread
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onRecent}>Recent threads</DropdownMenuItem>
        {card.kind === "standard" ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onArchive}>
              Archive project…
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onRemove}>
              Delete project…
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface SyncTarget {
  card: ProjectCard;
  hostId: string | null;
  merge: boolean;
}

interface SyncOutcome {
  name: string;
  ok: boolean;
  text: string;
}

function machineColumns(
  cards: readonly ProjectCard[],
  machines: readonly Machine[],
): Machine[] {
  const counts = new Map<string, number>();
  for (const card of cards)
    for (const location of card.locations)
      counts.set(location.hostId, (counts.get(location.hostId) ?? 0) + 1);
  return machines
    .filter((machine) => counts.has(machine.hostId))
    .sort(
      (a, b) =>
        (counts.get(b.hostId) ?? 0) - (counts.get(a.hostId) ?? 0) ||
        a.name.localeCompare(b.name),
    );
}

function planSummary(locations: readonly ProjectLocation[]): string {
  const counts = new Map<string, number>();
  for (const location of locations) {
    const kind = locationAction(location)?.kind;
    if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return (["commit", "pull", "push", "publish"] as const)
    .filter((kind) => counts.has(kind))
    .map((kind) => `${kind} ${counts.get(kind)}`)
    .join(", ");
}

function ProjectBoard() {
  const rpc = useRpc<typeof projectBoardRpcContract>();
  const navigate = useBbNavigate();
  const [listed, setListed] = useState<ProjectCard[] | null>(null);
  const [live, setLive] = useState<ReadonlyMap<string, ProjectGit>>(new Map());
  const [machines, setMachines] = useState<readonly Machine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<SyncOutcome[] | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<{
    label: string;
    done: number;
    total: number;
  } | null>(null);
  const [confirm, setConfirm] = useState<{ hostId: string | null } | null>(
    null,
  );
  const [onlyPending, setOnlyPending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [checked, setChecked] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [showHidden, setShowHidden] = useState(false);
  const [priorityBusy, setPriorityBusy] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [expanded, setExpanded] = useState<{
    projectId: string;
    panel: "recent" | "archive" | "remove";
  } | null>(null);
  const syncing = useRef(false);

  const refresh = useCallback(
    (fetch: boolean) => {
      if (fetch) setRefreshing(true);
      return rpc
        .call("refresh", { fetch })
        .then((result) => {
          setLive(new Map(result.projects.map((row) => [row.id, row])));
          setMachines(result.machines);
          setChecked(true);
          setNow(Date.now());
        })
        .catch((next) => {
          setError(next instanceof Error ? next.message : String(next));
        })
        .finally(() => {
          if (fetch) setRefreshing(false);
        });
    },
    [rpc],
  );

  useEffect(() => {
    void rpc
      .call("list", {})
      .then((result) => {
        setListed(result.cards);
        setMachines((current) =>
          current.length > 0 ? current : result.machines,
        );
      })
      .catch((next) => {
        setError(next instanceof Error ? next.message : String(next));
      });
    void refresh(false);
    const timer = window.setInterval(() => {
      if (!document.hidden && !syncing.current) void refresh(false);
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [rpc, refresh]);

  const cards = useMemo(
    () =>
      listed?.map((card) => {
        const git = live.get(card.id);
        return git ? { ...card, locations: git.locations } : card;
      }) ?? null,
    [listed, live],
  );
  const columns = useMemo(
    () => machineColumns(cards ?? [], machines),
    [cards, machines],
  );
  const shown = useMemo(() => {
    const ids = new Set(columns.map((column) => column.hostId));
    return (cards ?? []).map((card) => ({
      ...card,
      locations: card.locations.filter((location) => ids.has(location.hostId)),
    }));
  }, [cards, columns]);
  const active = shown.filter((card) => !card.hidden);
  const pendingLocations = (card: ProjectCard, hostId: string | null) =>
    card.locations.filter(
      (location) =>
        (hostId === null || location.hostId === hostId) && needsSync(location),
    );
  const pendingCards = (hostId: string | null) =>
    active.filter((card) => pendingLocations(card, hostId).length > 0);
  const pending = pendingCards(null);
  const merges = active.filter((card) =>
    card.locations.some(
      (location) => locationAction(location)?.kind === "merge",
    ),
  );
  const attention = new Set([...pending, ...merges].map((card) => card.id));
  const filtering = onlyPending && attention.size > 0;
  const visible = active.filter(
    (card) => !filtering || attention.has(card.id),
  );
  const hiddenCards = shown.filter((card) => card.hidden);

  const runSync = async (targets: SyncTarget[], label: string | null) => {
    if (targets.length === 0) return;
    syncing.current = true;
    setConfirm(null);
    setNote(null);
    setOutcomes(null);
    if (label) setBulk({ label, done: 0, total: targets.length });
    const results: SyncOutcome[] = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const target = targets[cursor]!;
        cursor += 1;
        const key = `${target.card.id}:${target.hostId ?? "*"}`;
        setBusy((current) => new Set(current).add(key));
        try {
          const result = await rpc.call(
            "sync",
            target.hostId
              ? {
                  projectId: target.card.id,
                  hostId: target.hostId,
                  merge: target.merge,
                }
              : { projectId: target.card.id, merge: target.merge },
          );
          results.push({
            name: target.card.name,
            ok: result.ok,
            text:
              [describeSteps(result.steps), result.error]
                .filter(Boolean)
                .join(". ") || "Already up to date",
          });
        } catch (next) {
          results.push({
            name: target.card.name,
            ok: false,
            text: next instanceof Error ? next.message : String(next),
          });
        } finally {
          setBusy((current) => {
            const rest = new Set(current);
            rest.delete(key);
            return rest;
          });
          if (label)
            setBulk((current) =>
              current ? { ...current, done: current.done + 1 } : current,
            );
          void refresh(false);
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(SYNC_CONCURRENCY, targets.length) },
        () => worker(),
      ),
    );
    syncing.current = false;
    setBulk(null);
    setOutcomes(results);
  };

  const startBulk = (hostId: string | null) => {
    const machine = machines.find((entry) => entry.hostId === hostId);
    void runSync(
      pendingCards(hostId).map((card) => ({ card, hostId, merge: false })),
      machine ? machine.name : "every machine",
    );
  };

  const setPriority = async (card: ProjectCard, priority: ProjectPriority) => {
    setPriorityBusy((current) => new Set(current).add(card.id));
    setNote(null);
    try {
      const result = await rpc.call("setPriority", {
        projectId: card.id,
        priority,
      });
      setListed((current) =>
        current
          ? sortCards(
              current.map((row) =>
                row.id === card.id
                  ? { ...row, priority: result.priority, hidden: result.hidden }
                  : row,
              ),
            )
          : current,
      );
    } catch (next) {
      setNote(next instanceof Error ? next.message : String(next));
    } finally {
      setPriorityBusy((current) => {
        const next = new Set(current);
        next.delete(card.id);
        return next;
      });
    }
  };

  const setHidden = async (card: ProjectCard, hidden: boolean) => {
    setPriorityBusy((current) => new Set(current).add(card.id));
    setNote(null);
    try {
      const result = await rpc.call("setHidden", {
        projectId: card.id,
        hidden,
      });
      setListed(
        (current) =>
          current?.map((row) =>
            row.id === card.id ? { ...row, hidden: result.hidden } : row,
          ) ?? null,
      );
      if (result.hidden)
        setExpanded((current) =>
          current?.projectId === card.id ? null : current,
        );
    } catch (next) {
      setNote(next instanceof Error ? next.message : String(next));
    } finally {
      setPriorityBusy((current) => {
        const next = new Set(current);
        next.delete(card.id);
        return next;
      });
    }
  };

  const removed = (card: ProjectCard) => {
    setExpanded(null);
    setListed((current) => current?.filter((row) => row.id !== card.id) ?? null);
    setNote(`Deleted ${card.name} and moved its folders to the Trash`);
  };

  const archived = (card: ProjectCard, archivedThreads: number) => {
    setExpanded(null);
    setListed(
      (current) =>
        current?.map((row) =>
          row.id === card.id ? { ...row, hidden: true } : row,
        ) ?? null,
    );
    setNote(
      `Archived ${card.name}: ${archivedThreads} ${archivedThreads === 1 ? "thread" : "threads"} archived, project hidden`,
    );
  };

  const renderCard = (card: ProjectCard) => {
    const panel =
      expanded?.projectId === card.id ? expanded.panel : null;
    const wholeBusy = busy.has(`${card.id}:*`);
    const remote = remoteLabel(card.remote);
    return (
      <div className="project-board-item" key={card.id}>
        <ProjectMenu
          card={card}
          saving={priorityBusy.has(card.id)}
          onPriority={(priority) => void setPriority(card, priority)}
          onHidden={(hidden) => void setHidden(card, hidden)}
          onRecent={() =>
            setExpanded({ projectId: card.id, panel: "recent" })
          }
          onArchive={() =>
            setExpanded({ projectId: card.id, panel: "archive" })
          }
          onRemove={() =>
            setExpanded({ projectId: card.id, panel: "remove" })
          }
        >
          <button
            className="project-board-open"
            type="button"
            onClick={() =>
              navigate.toCompose({
                projectId: card.id,
                focusPrompt: true,
              })
            }
          >
            <ProjectIcon card={card} />
            <strong>{card.name}</strong>
          </button>
          <span className="project-board-machines">
            {columns.map((column) => (
              <MachineCell
                key={column.hostId}
                remote={remote}
                busy={
                  wholeBusy || busy.has(`${card.id}:${column.hostId}`)
                }
                locked={bulk !== null || wholeBusy}
                location={card.locations.find(
                  (location) => location.hostId === column.hostId,
                )}
                onSync={(merge) =>
                  void runSync(
                    [{ card, hostId: column.hostId, merge }],
                    null,
                  )
                }
              />
            ))}
          </span>
          <RemoteCell card={card} now={now} />
          <button
            className="project-board-clock"
            type="button"
            title={`Recent threads in ${card.name}`}
            aria-label={`Recent threads in ${card.name}`}
            aria-expanded={panel === "recent"}
            aria-controls={`project-board-recent-${card.id}`}
            onClick={() =>
              setExpanded((current) =>
                current?.projectId === card.id &&
                current.panel === "recent"
                  ? null
                  : { projectId: card.id, panel: "recent" },
              )
            }
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              aria-hidden
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
          </button>
        </ProjectMenu>
        {panel === "recent" ? (
          <RecentThreads projectId={card.id} projectName={card.name} />
        ) : null}
        {panel === "archive" ? (
          <ArchiveProject
            card={card}
            onCancel={() => setExpanded(null)}
            onArchived={(count) => archived(card, count)}
          />
        ) : null}
        {panel === "remove" ? (
          <RemoveProject
            card={card}
            onCancel={() => setExpanded(null)}
            onRemoved={() => removed(card)}
          />
        ) : null}
      </div>
    );
  };

  const gridStyle =
    columns.length > 0
      ? ({
          "--project-board-machine-columns": `repeat(${columns.length}, var(--project-board-cell))`,
        } as CSSProperties)
      : undefined;

  const status = bulk
    ? `Syncing ${bulk.label}: ${bulk.done} of ${bulk.total}`
    : !checked
      ? "Checking every machine…"
      : pending.length + merges.length === 0
        ? "Everything is up to date"
        : [
            pending.length > 0
              ? `${countOf(pending.length, "project")} to sync`
              : null,
            merges.length > 0 ? `${merges.length} to merge` : null,
          ]
            .filter(Boolean)
            .join(" · ");
  const confirmMachine = confirm?.hostId
    ? machines.find((machine) => machine.hostId === confirm.hostId)
    : null;
  const confirmCards = confirm ? pendingCards(confirm.hostId) : [];
  const confirmLocations = confirmCards.flatMap((card) =>
    pendingLocations(card, confirm?.hostId ?? null),
  );

  return (
    <section className="project-board" style={gridStyle}>
      {error ? <div className="project-board-empty">{error}</div> : null}
      {!cards ? (
        <div className="project-board-empty">Loading…</div>
      ) : (
        <>
          <div className="project-board-toolbar">
            <span
              className="project-board-status"
              role="status"
              data-state={
                bulk || !checked
                  ? "busy"
                  : attention.size > 0
                    ? "pending"
                    : "synced"
              }
            >
              {status}
            </span>
            {attention.size > 0 ? (
              <button
                type="button"
                className="project-board-tool"
                aria-pressed={onlyPending}
                onClick={() => setOnlyPending((current) => !current)}
              >
                Only these
              </button>
            ) : null}
            <button
              type="button"
              className="project-board-tool"
              data-primary={pending.length > 0 || undefined}
              disabled={pending.length === 0 || bulk !== null}
              title="Bring every project up to date on every machine"
              onClick={() => setConfirm({ hostId: null })}
            >
              Sync all
            </button>
            <button
              type="button"
              className="project-board-tool project-board-refresh"
              aria-label="Check for changes"
              title="Fetch from the remote on every machine"
              disabled={refreshing}
              onClick={() => void refresh(true)}
            >
              <Icon
                name="RotateCcw"
                className={refreshing ? "size-3.5 animate-spin" : "size-3.5"}
                aria-hidden
              />
            </button>
          </div>
          {confirm && confirmCards.length > 0 ? (
            <div
              className="project-board-confirm"
              role="region"
              aria-label="Confirm sync"
            >
              <p>
                Sync {countOf(confirmCards.length, "project")}{" "}
                {confirmMachine ? `on ${confirmMachine.name}` : "on every machine"}
                : {planSummary(confirmLocations)}. Commits stage every change.
                Copies that need a merge are skipped.
              </p>
              <div className="project-board-remove-actions">
                <button
                  type="button"
                  onClick={() => startBulk(confirm.hostId)}
                >
                  Sync {countOf(confirmCards.length, "project")}
                </button>
                <button type="button" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
          {note ? (
            <div className="project-board-note" role="status">
              {note}
            </div>
          ) : null}
          {outcomes ? (
            <div className="project-board-outcomes" role="region" aria-label="Sync results">
              <ul>
                {outcomes.map((outcome, index) => (
                  <li key={index} data-ok={outcome.ok}>
                    <strong>{outcome.name}</strong> {outcome.text}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="project-board-tool"
                aria-label="Dismiss sync results"
                onClick={() => setOutcomes(null)}
              >
                <Icon name="X" className="size-3" aria-hidden />
              </button>
            </div>
          ) : null}
          <div className="project-board-list">
            {columns.length > 0 ? (
              <div className="project-board-row project-board-head">
                <span />
                <span />
                <span className="project-board-machines">
                  {columns.map((column) => {
                    const count = pendingCards(column.hostId).length;
                    return (
                      <span
                        key={column.hostId}
                        className="project-board-cell project-board-machine"
                        data-offline={!column.connected || undefined}
                        title={
                          column.connected
                            ? column.name
                            : `${column.name} is offline`
                        }
                      >
                        <Icon
                          name={platformIcon(column.platform)}
                          className="size-3.5 shrink-0"
                          aria-hidden
                        />
                        <span className="project-board-machine-name">
                          {column.name}
                        </span>
                        {count > 0 ? (
                          <button
                            type="button"
                            className="project-board-tool"
                            disabled={bulk !== null || !column.connected}
                            title={`Bring ${countOf(count, "project")} up to date on ${column.name}`}
                            onClick={() =>
                              setConfirm({ hostId: column.hostId })
                            }
                          >
                            Sync {count}
                          </button>
                        ) : null}
                      </span>
                    );
                  })}
                </span>
                <span className="project-board-cell project-board-machine">
                  <Icon
                    name="GithubLogo"
                    className="size-3.5 shrink-0"
                    aria-hidden
                  />
                  <span className="project-board-machine-name">
                    {shown.every(
                      (card) =>
                        card.remote === null ||
                        remoteLabel(card.remote) === "GitHub",
                    )
                      ? "GitHub"
                      : "Remote"}
                  </span>
                </span>
                <span />
              </div>
            ) : null}
            {visible.map(renderCard)}
            {hiddenCards.length > 0 ? (
              <button
                className="project-board-hidden-toggle"
                type="button"
                aria-expanded={showHidden}
                aria-controls="project-board-hidden-list"
                onClick={() => setShowHidden((current) => !current)}
              >
                {showHidden ? "Hide hidden" : "Show hidden"} (
                {hiddenCards.length})
              </button>
            ) : null}
            {showHidden && hiddenCards.length > 0 ? (
              <div
                id="project-board-hidden-list"
                className="project-board-hidden-list"
                role="group"
                aria-label="Hidden projects"
              >
                {hiddenCards.map(renderCard)}
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

function ProjectBoardSettings() {
  return (
    <div className="project-board-settings">
      <p>
        Each machine has a column, and the last column shows when the remote
        last changed. A cell is ✓ when that copy matches the remote; otherwise
        it is a button that brings it up to date: Commit (then push), Push,
        Pull, Publish a branch the remote lacks, or Merge when both sides have
        new commits. Sync above a column does this for every project on that
        machine, and Sync all does it everywhere. Commit stages everything and
        names the changed files. Add an OpenRouter key to have a model describe
        the change instead.
      </p>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.homepageSection({
    id: "project-board",
    title: "Projects",
    component: ProjectBoard,
  });
  app.slots.settingsSection({
    id: "project-board-settings",
    title: "Project board",
    description: "Optional OpenRouter key and model for commit messages.",
    component: ProjectBoardSettings,
  });
});
