import {
  experimental_useSidebarThreads as useSidebarThreads,
  useRpc,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk";
import { toast } from "sonner";
import type { t3sidebarRpcContract } from "./contract";

export const OTHERS_DROP = "others";

function moveFailure(error: unknown): string {
  if (!(error instanceof Error)) return "Try again.";
  if ("code" in error && error.code === "thread_move_shared_workspace")
    return "It shares a folder with other threads in its current project, so it can't move on its own.";
  return error.message.replace(/^HTTP \d+: /, "") || "Try again.";
}

export function useMoveToProject() {
  const sdk = useSdk();
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const { threads } = useSidebarThreads();

  return async (
    thread: PluginSidebarThread,
    project: Pick<PluginSidebarProject, "id" | "name">,
  ): Promise<boolean> => {
    try {
      await sdk.threads.experimental_moveToProject({
        threadIds: [thread.id],
        projectId: project.id,
      });
    } catch (error) {
      toast.error(`Couldn't move the thread to ${project.name}`, {
        description: moveFailure(error),
      });
      return false;
    }
    const parent = threads.find((row) => row.id === thread.parentThreadId);
    if (thread.parentThreadId !== null && parent?.projectId !== project.id) {
      try {
        await rpc.call("moveThread", {
          threadId: thread.id,
          parentThreadId: null,
        });
      } catch {
        toast.error(
          `Moved to ${project.name}, but the thread is still nested under its parent`,
        );
        return true;
      }
    }
    toast.success(`Moved to ${project.name}`);
    return true;
  };
}
