import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import type { RecapStatuses, ThreadRecapStatus } from "./recapStatus";
import { isWaiting, isWorking } from "./threadActivity";

export const CARD_STATES = [
  "needs_you",
  "failed",
  "look",
  "working",
  "waiting",
  "finished",
  "done",
] as const;
export type CardState = (typeof CARD_STATES)[number];

export interface CardStatus {
  state: CardState;
  phrase: string;
}

export const CARD_STATE_LABELS: Record<CardState, string> = {
  needs_you: "Needs you",
  failed: "Failed",
  look: "To review",
  working: "Working",
  waiting: "Waiting",
  finished: "Finished",
  done: "Done",
};

const FINISHED: CardStatus = { state: "finished", phrase: "Finished" };

const URGENT_STATES: ReadonlySet<CardState> = new Set(["needs_you", "failed"]);

function workingPhrase(thread: PluginSidebarThread): string {
  const label = thread.indicatorLabel;
  if (label?.startsWith("Retrying") || label?.startsWith("Compacting"))
    return label;
  const { workflows, backgroundAgents, planMode } = thread.activity;
  const doing =
    planMode > 0 || thread.indicator === "plan-mode"
      ? "Planning"
      : thread.runtimeStatus === "starting" ||
          thread.runtimeStatus === "provisioning"
        ? "Starting"
        : thread.runtimeStatus === "stopping"
          ? "Stopping"
          : "Working";
  return [
    doing,
    ...(workflows > 0 ? [counted(workflows, "workflow")] : []),
    ...(backgroundAgents > 0 ? [counted(backgroundAgents, "agent")] : []),
  ].join(", ");
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function certainStatus(thread: PluginSidebarThread): CardStatus | null {
  if (isWaiting(thread))
    return { state: "needs_you", phrase: "Needs your answer" };
  if (thread.status === "error" || thread.indicator === "unread-error")
    return { state: "failed", phrase: "Failed" };
  if (
    isWorking(thread) ||
    thread.indicator === "workflow" ||
    thread.indicator === "background-agent" ||
    thread.indicator === "plan-mode"
  )
    return { state: "working", phrase: workingPhrase(thread) };
  if (thread.queuedWork === "failed")
    return { state: "failed", phrase: "Message not sent" };
  if (thread.queuedWork === "waiting")
    return { state: "waiting", phrase: "Message waiting to send" };
  if (thread.runtimeStatus === "waiting-for-host")
    return {
      state: "waiting",
      phrase: `Waiting for ${thread.host?.name ?? "its machine"}`,
    };
  if (thread.status === "pending")
    return { state: "waiting", phrase: "Not started yet" };
  if (thread.status !== "idle")
    return { state: "working", phrase: workingPhrase(thread) };
  return null;
}

export function cardStatus(
  thread: PluginSidebarThread,
  recap: ThreadRecapStatus | null | undefined,
): CardStatus {
  const certain = certainStatus(thread);
  if (certain) return certain;
  return recap && recap.generatedAt >= thread.experimental_statusChangedAt
    ? { state: recap.state, phrase: recap.phrase }
    : FINISHED;
}

export function isOver({ state }: CardStatus): boolean {
  return state === "finished" || state === "done";
}

export interface ChildRow {
  thread: PluginSidebarThread;
  status: CardStatus;
}

export function childRows(
  children: readonly PluginSidebarThread[],
  recaps: RecapStatuses,
): ChildRow[] {
  return children
    .map((thread) => ({
      thread,
      status: cardStatus(thread, recaps[thread.id]),
    }))
    .sort((left, right) => rankOf(left.status) - rankOf(right.status));
}

function rankOf(status: CardStatus): number {
  return CARD_STATES.indexOf(status.state);
}

const SHOWN_CHILDREN = 4;

export function splitChildRows(
  rows: readonly ChildRow[],
  activeThreadId: string | null,
): { shown: readonly ChildRow[]; rest: readonly ChildRow[] } {
  const urgent = rows.filter(({ status }) => URGENT_STATES.has(status.state));
  const limit = Math.max(SHOWN_CHILDREN, urgent.length);
  if (rows.length <= limit + 1) return { shown: rows, rest: [] };
  const shown: ChildRow[] = [];
  const rest: ChildRow[] = [];
  rows.forEach((row, index) =>
    (index < limit || row.thread.id === activeThreadId ? shown : rest).push(
      row,
    ),
  );
  return { shown, rest };
}

export function summaryParts(
  rows: readonly ChildRow[],
  more = false,
): string[] {
  return CARD_STATES.filter((state) => state !== "finished")
    .map((state) => ({
      state,
      count: rows.filter(({ status }) =>
        state === "done" ? isOver(status) : status.state === state,
      ).length,
    }))
    .filter(({ count }) => count > 0)
    .map(({ state, count }, index) => {
      const words =
        state === "needs_you"
          ? count === 1
            ? "needs you"
            : "need you"
          : CARD_STATE_LABELS[state].toLowerCase();
      return `${count} ${more && index === 0 ? "more " : ""}${words}`;
    });
}

export function sortByNeed(
  threads: readonly PluginSidebarThread[],
  childThreads: ReadonlyMap<string, readonly PluginSidebarThread[]>,
  recaps: RecapStatuses,
): PluginSidebarThread[] {
  const need = (thread: PluginSidebarThread) => {
    const own = cardStatus(thread, recaps[thread.id]);
    const children = childRows(childThreads.get(thread.id) ?? [], recaps);
    return Math.min(
      rankOf(own),
      ...children.slice(0, 1).map(({ status }) => rankOf(status)),
    );
  };
  const ranks = new Map(threads.map((thread) => [thread.id, need(thread)]));
  return [...threads].sort(
    (left, right) =>
      ranks.get(left.id)! - ranks.get(right.id)! ||
      right.latestAttentionAt - left.latestAttentionAt ||
      left.id.localeCompare(right.id),
  );
}

export interface UsualPlace {
  host: string | null;
  branch: string | null;
}

function mostCommon(names: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  let best: string | null = null;
  for (const [name, count] of counts)
    if (count > (best === null ? 0 : counts.get(best)!)) best = name;
  const shared = best !== null && (counts.get(best)! > 1 || counts.size === 1);
  return shared ? best : null;
}

export function usualPlaces(
  threads: readonly PluginSidebarThread[],
): ReadonlyMap<string, UsualPlace> {
  const byProject = new Map<string, { hosts: string[]; branches: string[] }>();
  for (const { projectId, host, environment } of threads) {
    let seen = byProject.get(projectId);
    if (!seen) {
      seen = { hosts: [], branches: [] };
      byProject.set(projectId, seen);
    }
    if (host) seen.hosts.push(host.name);
    if (environment?.branchName) seen.branches.push(environment.branchName);
  }
  return new Map(
    [...byProject].map(([projectId, { hosts, branches }]) => [
      projectId,
      { host: mostCommon(hosts), branch: mostCommon(branches) },
    ]),
  );
}

export function placeOf(
  thread: PluginSidebarThread,
  usual: UsualPlace,
): { full: string; unusual: string } {
  const host = thread.host?.name ?? null;
  const branch = thread.environment?.branchName ?? null;
  const join = (parts: readonly (string | null)[]) =>
    parts.filter((part) => part !== null).join(" · ");
  return {
    full: join([host, branch]),
    unusual: join([
      host === usual.host ? null : host,
      branch === usual.branch ? null : branch,
    ]),
  };
}
