import type { PluginSidebarThread } from "@get-bb/plugin-sdk";

export interface ThreadActivitySummary {
  total: number;
  alwaysOn: number;
  working: number;
  done: number;
  errors: number;
  waiting: number;
}

export const EMPTY_THREAD_ACTIVITY: Readonly<ThreadActivitySummary> = {
  total: 0,
  alwaysOn: 0,
  working: 0,
  done: 0,
  errors: 0,
  waiting: 0,
};

export function isWorking(thread: PluginSidebarThread): boolean {
  const { activity } = thread;
  return (
    activity.workflows > 0 ||
    activity.backgroundAgents > 0 ||
    activity.planMode > 0 ||
    thread.indicator === "runtime" ||
    thread.indicator === "working-draft"
  );
}

export function isWaiting(thread: PluginSidebarThread): boolean {
  return (
    thread.hasPendingInteraction || thread.indicator === "waiting-for-input"
  );
}

export function isJustFinished(thread: PluginSidebarThread): boolean {
  return thread.indicator === "unread-success";
}

export function needsAttention(thread: PluginSidebarThread): boolean {
  return (
    isWorking(thread) ||
    isWaiting(thread) ||
    thread.indicator === "unread-error" ||
    isJustFinished(thread)
  );
}

export function withoutShelvedProjects(
  threads: readonly PluginSidebarThread[],
  shelvedProjectIds: ReadonlySet<string>,
  scope: string | null,
): PluginSidebarThread[] {
  if (scope !== null || shelvedProjectIds.size === 0) return [...threads];
  return threads.filter(
    (thread) =>
      !shelvedProjectIds.has(thread.projectId) || needsAttention(thread),
  );
}

export function combineActivity(
  summaries: readonly ThreadActivitySummary[],
): ThreadActivitySummary {
  const combined = { ...EMPTY_THREAD_ACTIVITY };
  for (const summary of summaries) {
    for (const key of Object.keys(
      combined,
    ) as (keyof ThreadActivitySummary)[]) {
      combined[key] += summary[key];
    }
  }
  return combined;
}

export function summarizeThreadActivity(
  threads: readonly PluginSidebarThread[],
  alwaysOnThreadIds: ReadonlySet<string>,
) {
  const total = { ...EMPTY_THREAD_ACTIVITY };
  const byProject = new Map<string, ThreadActivitySummary>();
  for (const thread of threads) {
    const summary = byProject.get(thread.projectId) ?? {
      ...EMPTY_THREAD_ACTIVITY,
    };
    const alwaysOn = alwaysOnThreadIds.has(thread.id);
    const waiting = isWaiting(thread);
    const error = thread.indicator === "unread-error";
    const working = isWorking(thread);
    const done = isJustFinished(thread);
    for (const target of [summary, total]) {
      target.total += 1;
      target.alwaysOn += Number(alwaysOn);
      target.waiting += Number(waiting);
      target.errors += Number(error);
      target.working += Number(working);
      target.done += Number(done);
    }
    byProject.set(thread.projectId, summary);
  }
  return { total, byProject };
}
