import { useMemo } from "react";
import { experimental_useSidebarThreads as useSidebarThreads } from "@get-bb/plugin-sdk/app";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk";

export interface ProjectPathInfo {
  projectId: string;
  name: string;
  path: string | null;
}

export function useProjectPaths(): Map<string, string | null> {
  const { threads, projects } = useSidebarThreads();

  return useMemo(() => {
    const result = new Map<string, string | null>();

    for (const thread of threads) {
      if (!thread.projectId) continue;

      const existing = result.get(thread.projectId);
      if (existing) continue;

      const workspacePath = (thread as any).environment?.workspacePath;
      if (workspacePath) {
        result.set(thread.projectId, workspacePath);
      }
    }

    for (const project of projects) {
      if (!result.has(project.id)) {
        result.set(project.id, null);
      }
    }

    return result;
  }, [threads, projects]);
}
