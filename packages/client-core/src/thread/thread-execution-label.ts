import type { ThreadExecutionState } from "@bb/domain";

export function getThreadExecutionLabel(
  state: ThreadExecutionState,
  now?: number,
): string {
  const elapsed =
    now === undefined
      ? ""
      : ` · ${Math.max(0, Math.floor((now - state.startedAt) / 1000))}s`;
  switch (state.phase) {
    case "retrying": {
      const reconnect = state.detail?.match(
        /^Reconnecting\.\.\.\s+(\d+)\/(\d+)/u,
      );
      const attemptNumber = state.attempt ?? reconnect?.[1];
      const maxAttempts = state.maxAttempts ?? reconnect?.[2];
      const attempt =
        attemptNumber == null
          ? ""
          : ` · attempt ${attemptNumber}${maxAttempts == null ? "" : `/${maxAttempts}`}`;
      const delay =
        now !== undefined && state.retryAt !== null && state.retryAt > now
          ? ` · next attempt in ${Math.ceil((state.retryAt - now) / 1000)}s`
          : "";
      const compacting = state.compactionStartedAt !== null;
      const compactionElapsed =
        state.compactionStartedAt !== null && now !== undefined
          ? ` · ${Math.max(0, Math.floor((now - state.compactionStartedAt) / 1000))}s`
          : "";
      const timeoutMs = state.detail?.match(/timeout \((\d+)ms\)/u)?.[1];
      const reason = timeoutMs
        ? ` · response timed out after ${Number(timeoutMs) / 1000}s`
        : "";
      const label = compacting
        ? "Compacting conversation · retrying connection"
        : "Retrying automatically";
      return `${label}${reason}${attempt}${delay}${compactionElapsed}`;
    }
    case "compacting":
      return `Compacting conversation · resumes automatically${elapsed}`;
    case "waiting":
      return `Waiting for model${elapsed}`;
    case "thinking":
      return "Thinking…";
    case "responding":
      return "Responding…";
    case "working":
      return "Working…";
  }
}
