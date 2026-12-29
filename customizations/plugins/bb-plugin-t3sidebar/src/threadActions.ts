import { useMemo } from "react";
import {
  experimental_useThreadActions as useThreadActions,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

export const ARCHIVE_ACTION_KEY = "bb--core/archive";
export const DELETE_ACTION_KEY = "bb--core/delete";
const LIFECYCLE_ACTION_KEYS = [ARCHIVE_ACTION_KEY, DELETE_ACTION_KEY];

export function useLifecycleThreadActions(thread: PluginSidebarThread) {
  const entries = useThreadActions(thread, { keys: LIFECYCLE_ACTION_KEYS });
  return useMemo(() => {
    const run = (key: string) => {
      void entries.find((entry) => entry.key === key)?.action.run();
    };
    return {
      archive: () => run(ARCHIVE_ACTION_KEY),
      requestDelete: () => run(DELETE_ACTION_KEY),
    };
  }, [entries]);
}
