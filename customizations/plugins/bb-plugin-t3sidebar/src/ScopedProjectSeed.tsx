import { useEffect } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { useProjectScope } from "./projectScope";

let appliedScope = "";
let pendingAppliedScopeReset: ReturnType<typeof setTimeout> | null = null;

function cancelAppliedScopeReset() {
  if (pendingAppliedScopeReset === null) return;
  clearTimeout(pendingAppliedScopeReset);
  pendingAppliedScopeReset = null;
}

function composerOpenedForAnotherProject(): boolean {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").has(
      "updateProject",
    );
  } catch {
    return false;
  }
}

export function ScopedProjectSeed() {
  const composer = useComposer();
  const { projects } = useSidebarThreads();
  const projectScope = useProjectScope();

  useEffect(() => {
    cancelAppliedScopeReset();
    return () => {
      cancelAppliedScopeReset();
      pendingAppliedScopeReset = setTimeout(() => {
        pendingAppliedScopeReset = null;
        appliedScope = "";
      }, 0);
    };
  }, []);

  const scope = composer.scope;
  const currentProjectId = scope.kind === "new-thread" ? scope.projectId : null;

  useEffect(() => {
    if (scope.kind !== "new-thread") return;
    const target = projectScope;
    if (!target) {
      appliedScope = "";
      return;
    }
    if (target === appliedScope) return;
    if (!projects.some((project) => project.id === target)) return;
    appliedScope = target;
    if (currentProjectId === target) return;
    if (composerOpenedForAnotherProject()) return;
    void composer.setSelection({ projectId: target }).catch(() => {});
  }, [composer, currentProjectId, projectScope, projects, scope.kind]);

  return null;
}
