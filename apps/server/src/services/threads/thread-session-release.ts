import { getEnvironment, getThread } from "@bb/db";
import type { Thread } from "@bb/domain";
import type { WorkSessionDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";

export async function releaseIdleThreadSession(
  deps: WorkSessionDeps,
  thread: Thread,
): Promise<boolean> {
  if (thread.status !== "idle" && thread.status !== "error") return false;
  const environment = thread.environmentId
    ? getEnvironment(deps.db, thread.environmentId)
    : null;
  if (!environment) return true;
  const result = await callHostOnlineRpc(deps, {
    command: { type: "thread.release", threadId: thread.id },
    hostId: environment.hostId,
    timeoutMs: 10_000,
  });
  return result.released;
}

export function createThreadSessionReleaseService(deps: WorkSessionDeps) {
  const pending = new Map<string, symbol>();
  const changedDuringRelease = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlight = new Set<string>();
  let disposed = false;

  function cancel(threadId: string): void {
    pending.delete(threadId);
    const timer = timers.get(threadId);
    if (timer) clearTimeout(timer);
    timers.delete(threadId);
  }

  async function release(threadId: string): Promise<void> {
    const request = pending.get(threadId);
    if (disposed || inFlight.has(threadId) || request === undefined) return;
    if (deps.hub.hasThreadInputFocus(threadId)) {
      cancel(threadId);
      return;
    }
    const thread = getThread(deps.db, threadId);
    if (
      !thread ||
      !deps.providerRegistry.get(thread.providerId)?.getThreadInputAvailability
    ) {
      cancel(threadId);
      return;
    }
    inFlight.add(threadId);
    try {
      if (await releaseIdleThreadSession(deps, thread)) {
        if (pending.get(threadId) === request) cancel(threadId);
      }
    } catch (error) {
      deps.logger.warn({ error, threadId }, "Idle session release failed");
    } finally {
      inFlight.delete(threadId);
      if (changedDuringRelease.delete(threadId)) schedule(threadId);
    }
  }

  function schedule(threadId: string): void {
    if (disposed || timers.has(threadId) || !pending.has(threadId)) return;
    if (inFlight.has(threadId)) {
      changedDuringRelease.add(threadId);
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(threadId);
      void release(threadId);
    }, 250);
    timer.unref();
    timers.set(threadId, timer);
  }

  const stopFocusListener = deps.hub.onThreadInputFocusChanged((threadId) => {
    if (deps.hub.hasThreadInputFocus(threadId)) {
      cancel(threadId);
    } else {
      pending.set(threadId, Symbol());
      schedule(threadId);
    }
  });
  const stopChangeListener = deps.hub.onChangedMessage((message) => {
    if (message.entity === "thread" && message.id) schedule(message.id);
    if (
      message.entity === "host" &&
      message.changes.includes("host-connected")
    ) {
      for (const threadId of pending.keys()) schedule(threadId);
    }
  });

  return {
    dispose() {
      disposed = true;
      stopFocusListener();
      stopChangeListener();
      for (const threadId of pending.keys()) cancel(threadId);
    },
  };
}
