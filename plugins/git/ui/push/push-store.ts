import { toast } from "sonner";
import type { Client, Environments } from "@get-bb/plugin";
import {
  PUSH_FAILED_TITLE,
  gitActionErrorMessage,
} from "../commit/commit-errors.js";
import {
  enqueueGitAction,
  type GitActionToastCopy,
} from "../git-action-queue.js";

export type Pushes = Pick<Client<typeof Environments, "app">, "push">;

export interface PushTarget {
  threadId: string;
  environmentId: string;
}

const PUSH_TOAST_COPY: GitActionToastCopy = {
  pending: "Pushing",
  queued: "Push queued",
};

async function runPush(
  environments: Pushes,
  environmentId: string,
  toastId: string | number,
): Promise<void> {
  try {
    const response = await environments.push(environmentId);
    const commitLabel = response.pushedCommitCount === 1 ? "commit" : "commits";
    toast.success(response.message, {
      id: toastId,
      description: `${response.pushedCommitCount} ${commitLabel}`,
    });
  } catch (error) {
    const message = gitActionErrorMessage(error, PUSH_FAILED_TITLE);
    toast.error(PUSH_FAILED_TITLE, {
      id: toastId,
      ...(message === PUSH_FAILED_TITLE ? {} : { description: message }),
    });
  }
}

export function push(environments: Pushes, target: PushTarget): Promise<void> {
  return enqueueGitAction(target.threadId, PUSH_TOAST_COPY, (toastId) =>
    runPush(environments, target.environmentId, toastId),
  );
}
