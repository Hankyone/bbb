import { PENDING_TTL_MS, type PendingAttach } from "./pending.ts";

export type NewThreadLike = {
  id: string;
  projectId?: string | null;
  parentThreadId?: string | null;
};

export type AdoptDecision =
  | { action: "skip"; reason: string }
  | { action: "adopt"; childThreadId: string; title: string };

export function decideAdopt(
  pending: PendingAttach | null,
  thread: NewThreadLike,
  now: number,
): AdoptDecision {
  if (!pending) return { action: "skip", reason: "no-pending" };
  if (now - pending.attachedAt > PENDING_TTL_MS) {
    return { action: "skip", reason: "stale" };
  }
  if (thread.id === pending.threadId) {
    return { action: "skip", reason: "same-thread" };
  }
  if (thread.parentThreadId) {
    return { action: "skip", reason: "already-child" };
  }
  if (
    pending.projectId &&
    thread.projectId &&
    pending.projectId !== thread.projectId
  ) {
    return { action: "skip", reason: "project-mismatch" };
  }
  return {
    action: "adopt",
    childThreadId: pending.threadId,
    title: pending.title,
  };
}
