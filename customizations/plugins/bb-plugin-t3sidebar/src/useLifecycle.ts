import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import type { t3sidebarRpcContract } from "./contract";
import { isWorking } from "./threadActivity";
import {
  canPark,
  nextWakeDelayMs,
  resolveShelf,
  type ThreadLifecycleRow,
  type ThreadShelf,
} from "./lifecycle";
import { hydrateSettledThread, type SettledThreadSnapshot } from "./inbox";

export interface LifecycleApi {
  shelfFor(thread: PluginSidebarThread): ThreadShelf;
  canPark(thread: PluginSidebarThread): boolean;
  wakeAtFor(thread: PluginSidebarThread): number | null;
  settledAtFor(threadId: string): number | null;
  settledThreads: PluginSidebarThread[];
  settle(threadId: string): void;
  unsettle(threadId: string): void;
  snooze(threadId: string, snoozedUntil: number): void;
  unsnooze(threadId: string): void;
}

export function useLifecycle(
  threads: readonly PluginSidebarThread[],
): LifecycleApi {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const [rows, setRows] = useState<ReadonlyMap<string, ThreadLifecycleRow>>(
    () => new Map(),
  );
  const [settledSnapshots, setSettledSnapshots] = useState<
    readonly SettledThreadSnapshot[]
  >([]);
  const [now, setNow] = useState(() => Date.now());

  const requestSeq = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const result = await rpc.call("listLifecycle", {});
      if (seq !== requestSeq.current) return;
      setRows(new Map(result.rows.map((row) => [row.threadId, row])));
      setSettledSnapshots(result.settledThreads ?? []);
    } catch {}
  }, [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useRealtime("lifecycle", () => {
    void refresh();
  });

  useEffect(() => {
    const armedAt = Date.now();
    const delay = nextWakeDelayMs(
      [...rows.values()].flatMap((row) =>
        row.snoozedUntil === null ? [] : [row.snoozedUntil],
      ),
      armedAt,
    );
    if (delay === null) return;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [now, rows]);

  const actions = useMemo(() => {
    const mutate = (
      method: "settle" | "unsettle" | "unsnooze",
      threadId: string,
    ) => {
      void rpc.call(method, { threadId });
    };
    return {
      settle: (threadId: string) => mutate("settle", threadId),
      unsettle: (threadId: string) => mutate("unsettle", threadId),
      unsnooze: (threadId: string) => mutate("unsnooze", threadId),
      snooze: (threadId: string, snoozedUntil: number) => {
        void rpc.call("snooze", { threadId, snoozedUntil });
      },
    };
  }, [rpc]);

  return useMemo<LifecycleApi>(() => {
    const signalsFor = (thread: PluginSidebarThread) => ({
      hasPendingInteraction: thread.hasPendingInteraction,
      isWorking: isWorking(thread),
      isUnread: thread.isUnread,
      latestAttentionAt: thread.latestAttentionAt,
      isArchived: thread.isArchived,
    });
    return {
      shelfFor: (thread) =>
        resolveShelf(rows.get(thread.id), signalsFor(thread), now),
      canPark: (thread) => canPark(signalsFor(thread)),
      wakeAtFor: (thread) => rows.get(thread.id)?.snoozedUntil ?? null,
      settledAtFor: (threadId) =>
        rows.get(threadId)?.settledAt ??
        settledSnapshots.find((snapshot) => snapshot.id === threadId)
          ?.parkedAt ??
        null,
      settledThreads: settledSnapshots
        .filter((snapshot) => {
          const live = threads.find((thread) => thread.id === snapshot.id);
          return live === undefined || live.isArchived;
        })
        .map(hydrateSettledThread),
      ...actions,
    };
  }, [actions, now, rows, settledSnapshots, threads]);
}
