import type { PluginSidebarThread } from "@get-bb/plugin-sdk";

type ThreadsById = ReadonlyMap<string, PluginSidebarThread>;

function indexThreads(threads: readonly PluginSidebarThread[]): ThreadsById {
  return new Map(threads.map((thread) => [thread.id, thread]));
}

function canNestIn(
  byId: ThreadsById,
  threadId: string,
  parentThreadId: string,
): boolean {
  const thread = byId.get(threadId);
  const parent = byId.get(parentThreadId);
  if (
    !thread ||
    !parent ||
    thread.isArchived ||
    parent.isArchived ||
    thread.parentThreadId === parentThreadId
  )
    return false;
  const seen = new Set<string>([threadId]);
  let cursor: string | null = parentThreadId;
  while (cursor !== null) {
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    const row = byId.get(cursor);
    if (!row) return false;
    cursor = row.parentThreadId;
  }
  return true;
}

export function canNestThread(
  threads: readonly PluginSidebarThread[],
  threadId: string,
  parentThreadId: string,
): boolean {
  return canNestIn(indexThreads(threads), threadId, parentThreadId);
}

export function nestingCandidates(
  threads: readonly PluginSidebarThread[],
  threadId: string,
): PluginSidebarThread[] {
  const byId = indexThreads(threads);
  return threads.filter((candidate) => canNestIn(byId, threadId, candidate.id));
}
