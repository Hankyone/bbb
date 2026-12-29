import { createElement, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { Client, Environments } from "@get-bb/plugin";
import { CommitToastDescription } from "./CommitToastDescription.js";
import { COMMIT_FAILED_TITLE, commitErrorMessage } from "./commit-errors.js";
import {
  enqueueGitAction,
  type GitActionToastCopy,
} from "../git-action-queue.js";

const COMMIT_TOAST_COPY: GitActionToastCopy = {
  pending: "Creating commit",
  queued: "Commit queued",
};

type Commits = Pick<Client<typeof Environments, "app">, "commit">;

export interface CommitDialogTarget {
  threadId: string;
  environmentId: string;
}

let dialogTarget: CommitDialogTarget | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setDialogTarget(next: CommitDialogTarget | null): void {
  if (dialogTarget === next) return;
  dialogTarget = next;
  for (const listener of listeners) listener();
}

export function openCommitDialog(target: CommitDialogTarget): void {
  setDialogTarget(target);
}

export function closeCommitDialog(): void {
  setDialogTarget(null);
}

export function closeCommitDialogUnlessShown(
  shownThreadIds: readonly string[],
): void {
  if (
    dialogTarget !== null &&
    !shownThreadIds.includes(dialogTarget.threadId)
  ) {
    setDialogTarget(null);
  }
}

export function useCommitDialogTarget(): CommitDialogTarget | null {
  return useSyncExternalStore(subscribe, () => dialogTarget);
}

async function runCommit(
  environments: Commits,
  environmentId: string,
  toastId: string | number,
): Promise<void> {
  try {
    const response = await environments.commit(environmentId);
    toast.success("Commit created", {
      id: toastId,
      description: createElement(CommitToastDescription, {
        commitSha: response.commitSha,
        commitSubject: response.commitSubject,
      }),
    });
  } catch (error) {
    const message = commitErrorMessage(error);
    toast.error(COMMIT_FAILED_TITLE, {
      id: toastId,
      ...(message === COMMIT_FAILED_TITLE ? {} : { description: message }),
    });
  }
}

export function commit(
  environments: Commits,
  target: CommitDialogTarget,
): Promise<void> {
  return enqueueGitAction(target.threadId, COMMIT_TOAST_COPY, (toastId) =>
    runCommit(environments, target.environmentId, toastId),
  );
}
