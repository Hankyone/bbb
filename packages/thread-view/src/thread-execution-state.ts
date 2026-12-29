import type { ThreadExecutionState } from "@bb/domain";
import type { ThreadEventWithMeta } from "./build-event-projection.js";

export const THREAD_EXECUTION_EVENT_TYPES: ReadonlySet<string> = new Set([
  "turn/started",
  "turn/completed",
  "system/thread/interrupted",
  "thread/context/cleared",
  "provider/error",
  "thread/compacted",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "item/reasoning/textDelta",
  "item/reasoning/summaryTextDelta",
  "item/commandExecution/outputDelta",
]);

export function extractThreadExecutionState(
  events: readonly ThreadEventWithMeta[],
): ThreadExecutionState | undefined {
  let state: ThreadExecutionState | undefined;
  let compactionStartedAt: number | null = null;
  const setPhase = (
    phase: ThreadExecutionState["phase"],
    startedAt: number,
  ): ThreadExecutionState => {
    const next = {
      phase,
      startedAt,
      detail: null,
      attempt: null,
      maxAttempts: null,
      retryAt: null,
      compactionStartedAt,
    };
    state = next;
    return next;
  };
  for (const { event, meta } of [...events].sort(
    (a, b) => a.meta.seq - b.meta.seq,
  )) {
    if (event.type === "turn/started") {
      compactionStartedAt = null;
      setPhase("waiting", meta.createdAt);
    } else if (
      event.type === "turn/completed" ||
      event.type === "system/thread/interrupted" ||
      event.type === "thread/context/cleared"
    ) {
      state = undefined;
      compactionStartedAt = null;
    } else if (event.type === "provider/error") {
      if (event.willRetry === true) {
        state = {
          ...setPhase("retrying", meta.createdAt),
          detail: event.detail ?? event.message,
          attempt: event.retry?.attempt ?? null,
          maxAttempts: event.retry?.maxAttempts ?? null,
          retryAt: event.retry ? meta.createdAt + event.retry.delayMs : null,
        };
      } else {
        state = undefined;
        compactionStartedAt = null;
      }
    } else if (
      event.type === "thread/compacted" ||
      ((event.type === "item/started" || event.type === "item/completed") &&
        event.item.type === "contextCompaction")
    ) {
      compactionStartedAt =
        event.type === "item/started" ? meta.createdAt : null;
      setPhase(
        compactionStartedAt === null ? "waiting" : "compacting",
        meta.createdAt,
      );
    } else if (
      event.type === "item/agentMessage/delta" ||
      event.type === "item/reasoning/textDelta" ||
      event.type === "item/reasoning/summaryTextDelta" ||
      event.type === "item/commandExecution/outputDelta"
    ) {
      if (event.delta.length === 0) continue;
      const phase =
        event.type === "item/agentMessage/delta"
          ? "responding"
          : event.type === "item/commandExecution/outputDelta"
            ? "working"
            : "thinking";
      setPhase(
        compactionStartedAt === null ? phase : "compacting",
        meta.createdAt,
      );
    } else if (
      event.type === "item/started" ||
      event.type === "item/completed"
    ) {
      const phase =
        event.type === "item/completed"
          ? "working"
          : event.item.type === "reasoning"
            ? "thinking"
            : event.item.type === "agentMessage"
              ? "responding"
              : "working";
      setPhase(
        compactionStartedAt === null ? phase : "compacting",
        meta.createdAt,
      );
    }
  }
  return state;
}
