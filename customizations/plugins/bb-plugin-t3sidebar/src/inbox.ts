import type { PluginSidebarThread } from "@get-bb/plugin-sdk";

export function sortByCreatedAtDescending<
  T extends { readonly id: string; readonly createdAt: number },
>(threads: readonly T[]): T[] {
  return [...threads].sort(
    (left, right) =>
      right.createdAt - left.createdAt || left.id.localeCompare(right.id),
  );
}

export function sortByFinishedAtDescending<
  T extends { readonly id: string; readonly latestAttentionAt: number },
>(threads: readonly T[]): T[] {
  return [...threads].sort(
    (left, right) =>
      right.latestAttentionAt - left.latestAttentionAt ||
      left.id.localeCompare(right.id),
  );
}

export function threadDisplayTitle(thread: PluginSidebarThread): string {
  const title = thread.title?.trim();
  if (title) return title;
  const fallback = thread.titleFallback?.trim();
  return fallback ? fallback : "Untitled thread";
}

export function filterByProject(
  threads: readonly PluginSidebarThread[],
  projectId: string | null,
): PluginSidebarThread[] {
  if (projectId === null) return [...threads];
  return threads.filter((thread) => thread.projectId === projectId);
}

export function visibleInboxThreads(
  threads: readonly PluginSidebarThread[],
): PluginSidebarThread[] {
  return threads.filter((thread) => !thread.isArchived);
}

export const RECENT_SETTLED_LIMIT = 30;

export interface SettledThreadSnapshot {
  id: string;
  projectId: string;
  title: string | null;
  titleFallback: string | null;
  parentThreadId: string | null;
  providerId: string;
  createdAt: number;
  updatedAt: number;
  latestAttentionAt: number;
  parkedAt?: number;
}

export interface SnapshotSourceThread {
  id: string;
  projectId: string;
  title?: string | null;
  titleFallback?: string | null;
  parentThreadId?: string | null;
  providerId: string;
  createdAt: number;
  updatedAt: number;
  latestAttentionAt: number;
  archivedAt?: number | null;
  parkedAt?: number;
}

export function snapshotFromThread(
  thread: SnapshotSourceThread,
): SettledThreadSnapshot | null {
  if (
    !thread.id ||
    !thread.projectId ||
    !thread.providerId ||
    typeof thread.createdAt !== "number" ||
    typeof thread.updatedAt !== "number" ||
    typeof thread.latestAttentionAt !== "number"
  ) {
    return null;
  }
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title ?? null,
    titleFallback: thread.titleFallback ?? null,
    parentThreadId: thread.parentThreadId ?? null,
    providerId: thread.providerId,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    latestAttentionAt: thread.latestAttentionAt,
    parkedAt: thread.archivedAt ?? thread.parkedAt ?? thread.updatedAt,
  };
}

export function recentSettledSnapshots(
  rows: readonly {
    settledAt: number | null;
    snapshot: SettledThreadSnapshot | null;
  }[],
): SettledThreadSnapshot[] {
  return rows
    .filter(
      (
        row,
      ): row is {
        settledAt: number;
        snapshot: SettledThreadSnapshot;
      } => row.settledAt !== null && row.snapshot !== null,
    )
    .sort(
      (left, right) =>
        right.settledAt - left.settledAt ||
        left.snapshot.id.localeCompare(right.snapshot.id),
    )
    .slice(0, RECENT_SETTLED_LIMIT)
    .map((row) => row.snapshot);
}

function parkedAtOf(snapshot: SettledThreadSnapshot): number {
  return snapshot.parkedAt ?? snapshot.updatedAt;
}

export function collectSettledSnapshots(
  listed: readonly SettledThreadSnapshot[],
  stored: readonly {
    settledAt: number | null;
    snapshot: SettledThreadSnapshot | null;
  }[],
): SettledThreadSnapshot[] {
  const byId = new Map<string, SettledThreadSnapshot>();
  for (const snapshot of recentSettledSnapshots(stored)) {
    byId.set(snapshot.id, snapshot);
  }
  for (const snapshot of listed) {
    byId.set(snapshot.id, snapshot);
  }
  return [...byId.values()]
    .sort(
      (left, right) =>
        parkedAtOf(right) - parkedAtOf(left) || left.id.localeCompare(right.id),
    )
    .slice(0, RECENT_SETTLED_LIMIT);
}

const QUIET_ACTIVITY = {
  workflows: 0,
  backgroundAgents: 0,
  backgroundCommands: 0,
  planMode: 0,
} as const;

export function hydrateSettledThread(
  snapshot: SettledThreadSnapshot,
): PluginSidebarThread {
  return {
    id: snapshot.id,
    projectId: snapshot.projectId,
    title: snapshot.title,
    titleFallback: snapshot.titleFallback,
    displayTitle: snapshot.title ?? snapshot.titleFallback ?? snapshot.id,
    parentThreadId: snapshot.parentThreadId,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: snapshot.providerId,
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: { ...QUIET_ACTIVITY },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: true,
    archivedAt: snapshot.updatedAt,
    href: `/projects/${snapshot.projectId}/threads/${snapshot.id}`,
    isHidden: false,
    environment: null,
    host: null,
    experimental_workEnvironmentIds: [],
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    lastReadAt: null,
    latestAttentionAt: snapshot.latestAttentionAt,
    experimental_statusChangedAt: snapshot.updatedAt,
  };
}

export function mergeSettledThreads(
  live: readonly PluginSidebarThread[],
  archived: readonly PluginSidebarThread[],
  settledAtFor: (threadId: string) => number | null,
): PluginSidebarThread[] {
  const byId = new Map<string, PluginSidebarThread>();
  for (const thread of archived) byId.set(thread.id, thread);
  for (const thread of live) byId.set(thread.id, thread);
  return [...byId.values()]
    .sort(
      (left, right) =>
        (settledAtFor(right.id) ?? right.createdAt) -
          (settledAtFor(left.id) ?? left.createdAt) ||
        left.id.localeCompare(right.id),
    )
    .slice(0, RECENT_SETTLED_LIMIT);
}

export function partitionPinned(threads: readonly PluginSidebarThread[]): {
  pinned: PluginSidebarThread[];
  inbox: PluginSidebarThread[];
} {
  const pinned: PluginSidebarThread[] = [];
  const inbox: PluginSidebarThread[] = [];
  for (const thread of threads) {
    (thread.isPinned ? pinned : inbox).push(thread);
  }
  return { pinned, inbox };
}

export function hideChildrenOfVisibleParents(
  threads: readonly PluginSidebarThread[],
): PluginSidebarThread[] {
  const visibleIds = new Set(threads.map((thread) => thread.id));
  return threads.filter(
    (thread) =>
      thread.parentThreadId === null || !visibleIds.has(thread.parentThreadId),
  );
}

type ChildThreads = ReadonlyMap<string, readonly PluginSidebarThread[]>;

export function createChildThreadIndex() {
  let previous: ChildThreads = new Map();
  return (threads: readonly PluginSidebarThread[]): ChildThreads => {
    previous = childThreadsByParent(threads, previous);
    return previous;
  };
}

function childThreadsByParent(
  threads: readonly PluginSidebarThread[],
  previous: ChildThreads,
): ChildThreads {
  const parentOf = new Map(
    threads.map((thread) => [thread.id, thread.parentThreadId]),
  );
  const byParent = new Map<string, PluginSidebarThread[]>();
  for (const thread of threads) {
    const seen = new Set([thread.id]);
    let ancestor = thread.parentThreadId;
    while (ancestor !== null && !seen.has(ancestor)) {
      seen.add(ancestor);
      const nested = byParent.get(ancestor);
      if (nested === undefined) byParent.set(ancestor, [thread]);
      else nested.push(thread);
      ancestor = parentOf.get(ancestor) ?? null;
    }
  }
  const result = new Map<string, readonly PluginSidebarThread[]>();
  for (const [parentThreadId, children] of byParent) {
    children.sort((left, right) => left.createdAt - right.createdAt);
    const before = previous.get(parentThreadId);
    const unchanged =
      before?.length === children.length &&
      before.every((child, index) => child === children[index]);
    result.set(parentThreadId, unchanged ? before : children);
  }
  return result;
}
