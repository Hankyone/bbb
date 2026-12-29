import { toast } from "sonner";

export interface GitActionToastCopy {
  pending: string;
  queued: string;
}

interface GitActionQueue {
  tail: Promise<void>;
  pending: number;
}

const queues = new Map<string, GitActionQueue>();

export function enqueueGitAction(
  threadId: string,
  copy: GitActionToastCopy,
  run: (toastId: string | number) => Promise<void>,
): Promise<void> {
  const queue = queues.get(threadId) ?? {
    tail: Promise.resolve(),
    pending: 0,
  };
  queues.set(threadId, queue);
  const isQueued = queue.pending > 0;
  queue.pending += 1;
  const toastId = toast.loading(isQueued ? copy.queued : copy.pending);
  const runQueued = async (): Promise<void> => {
    if (isQueued) toast.loading(copy.pending, { id: toastId });
    await run(toastId);
  };
  const queued = queue.tail.then(runQueued, runQueued);
  queue.tail = queued
    .catch(() => undefined)
    .finally(() => {
      queue.pending -= 1;
      if (queue.pending === 0 && queues.get(threadId) === queue) {
        queues.delete(threadId);
      }
    });
  return queued;
}
