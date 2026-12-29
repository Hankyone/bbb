import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { z } from "zod";
import type { t3sidebarRpcContract } from "./contract";
import {
  applySidebarPreferenceChange,
  defaultSidebarPreferences,
  PREFERENCES_CHANNEL,
  sidebarPreferencesSchema,
  type SidebarPreferenceChange,
  type SidebarPreferences,
} from "./preferences";

type PreferencesRpc = ReturnType<typeof useRpc<typeof t3sidebarRpcContract>>;

const CACHE_KEY = "t3sidebar.preferences.v1";
const broadcastSchema = z.object({ preferences: sidebarPreferencesSchema });

let confirmed = readCachedPreferences();
let loaded = false;
let pending: SidebarPreferenceChange[] = [];
let snapshot = confirmed;
let inFlightRefresh: Promise<void> | null = null;
let syncedConnection: ReturnType<typeof useRealtimeConnectionState> | null =
  null;
const listeners = new Set<() => void>();

function readCachedPreferences(): SidebarPreferences {
  try {
    const raw = globalThis.localStorage?.getItem(CACHE_KEY);
    if (!raw) return defaultSidebarPreferences;
    const parsed = sidebarPreferencesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : defaultSidebarPreferences;
  } catch {
    return defaultSidebarPreferences;
  }
}

function publish() {
  const next = pending.reduce(applySidebarPreferenceChange, confirmed);
  if (haveSameChoices(snapshot, next)) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

function haveSameChoices(
  left: SidebarPreferences,
  right: SidebarPreferences,
): boolean {
  return (
    JSON.stringify({ ...left, revision: 0 }) ===
    JSON.stringify({ ...right, revision: 0 })
  );
}

function accept(next: SidebarPreferences) {
  if (loaded && next.revision < confirmed.revision) return;
  confirmed = next;
  loaded = true;
  try {
    globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {}
}

function refresh(rpc: PreferencesRpc): Promise<void> {
  return rpc
    .call("getPreferences", {})
    .then(accept, () => {})
    .finally(publish);
}

function ensureFresh(rpc: PreferencesRpc): Promise<void> {
  inFlightRefresh ??= refresh(rpc).finally(() => {
    inFlightRefresh = null;
  });
  return inFlightRefresh;
}

function sameTarget(
  left: SidebarPreferenceChange,
  right: SidebarPreferenceChange,
): boolean {
  if (left.key === "threadExpanded" || right.key === "threadExpanded") {
    return (
      left.key === "threadExpanded" &&
      right.key === "threadExpanded" &&
      left.threadId === right.threadId
    );
  }
  return left.key === right.key;
}

function updatePreference(
  rpc: PreferencesRpc,
  change: SidebarPreferenceChange,
) {
  pending = [...pending.filter((entry) => !sameTarget(entry, change)), change];
  publish();
  const settle = () => {
    pending = pending.filter((entry) => entry !== change);
  };
  void rpc.call("setPreference", change).then(
    (next) => {
      settle();
      accept(next);
      publish();
    },
    () => {
      settle();
      publish();
      toast.error("Couldn't save sidebar preferences. Try again.");
      void refresh(rpc);
    },
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return snapshot;
}

export function resetSidebarPreferencesForTests() {
  globalThis.localStorage?.removeItem(CACHE_KEY);
  confirmed = defaultSidebarPreferences;
  loaded = false;
  pending = [];
  inFlightRefresh = null;
  syncedConnection = null;
  snapshot = confirmed;
}

export function useSidebarPreferencesSync() {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const connection = useRealtimeConnectionState();
  useEffect(() => {
    if (loaded && connection === syncedConnection) return;
    syncedConnection = connection;
    void ensureFresh(rpc);
  }, [rpc, connection]);
  useRealtime(PREFERENCES_CHANNEL, (payload) => {
    const parsed = broadcastSchema.safeParse(payload);
    if (!parsed.success) {
      void refresh(rpc);
      return;
    }
    accept(parsed.data.preferences);
    publish();
  });
}

export function useThreadExpanded(threadId: string) {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const isExpanded = useSyncExternalStore(subscribe, () =>
    snapshot.expandedThreadIds.includes(threadId),
  );
  const setIsExpanded = useCallback(
    (value: boolean) => {
      if (loaded && snapshot.expandedThreadIds.includes(threadId) === value) {
        return;
      }
      updatePreference(rpc, { key: "threadExpanded", threadId, value });
    },
    [rpc, threadId],
  );
  return { isExpanded, setIsExpanded };
}

export function useSidebarPreferences() {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const preferences = useSyncExternalStore(subscribe, getSnapshot);
  const update = useCallback(
    (change: SidebarPreferenceChange) => updatePreference(rpc, change),
    [rpc],
  );
  return { preferences, update };
}
