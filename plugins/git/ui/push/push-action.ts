import { useMemo } from "react";
import type {
  ThreadAction,
  ThreadActionDataInput,
  ThreadActionTarget,
} from "@get-bb/plugin/ui";
import { resolveWorkspacePushTarget } from "../../push-target.js";
import { useHeaderGitWorkspaces } from "../commit/commit-action.js";
import { push, type Pushes } from "./push-store.js";

export interface PushActionData {
  showCommitButton: boolean;
  environmentIdsToPush: ReadonlySet<string>;
}

function usePushActionData({ threads }: ThreadActionDataInput): PushActionData {
  const { showCommitButton, workspaces } = useHeaderGitWorkspaces(threads);
  return useMemo(
    () => ({
      showCommitButton,
      environmentIdsToPush: new Set(
        [...workspaces]
          .filter(
            ([, workspace]) =>
              !workspace.workingTree.hasUncommittedChanges &&
              resolveWorkspacePushTarget(workspace) !== null,
          )
          .map(([environmentId]) => environmentId),
      ),
    }),
    [showCommitButton, workspaces],
  );
}

export function pushThreadAction(environments: Pushes) {
  return {
    id: "push",
    placement: "header" as const,
    group: "git",
    title: "Push",
    icon: "GitBranch",
    useData: usePushActionData,
    item: ({
      thread,
      data,
    }: {
      thread: ThreadActionTarget;
      data: PushActionData;
    }): ThreadAction | null => {
      const environment = thread.environment;
      if (
        !data.showCommitButton ||
        thread.archivedAt !== null ||
        environment === null ||
        !data.environmentIdsToPush.has(environment.id)
      ) {
        return null;
      }
      return {
        label: "Push",
        icon: "GitBranch",
        run: () => {
          void push(environments, {
            threadId: thread.id,
            environmentId: environment.id,
          });
        },
      };
    },
  };
}
