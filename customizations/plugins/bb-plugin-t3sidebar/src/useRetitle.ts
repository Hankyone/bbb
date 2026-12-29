import { useCallback, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { t3sidebarRpcContract } from "./contract";
import { summarizeRetitle } from "./retitle";

export function useRetitle() {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const [pending, setPending] = useState(false);
  const retitle = useCallback(
    async (threadIds: readonly string[]) => {
      if (threadIds.length === 0 || pending) return;
      setPending(true);
      const toastId = toast.loading(
        threadIds.length === 1
          ? "Retitling thread…"
          : `Retitling ${threadIds.length} threads…`,
      );
      try {
        const { results, skippedFrozen } = await rpc.call("retitleThreads", {
          threadIds: [...threadIds],
        });
        const summary = summarizeRetitle(results, skippedFrozen.length);
        (summary.ok ? toast.success : toast.error)(summary.message, {
          id: toastId,
          description: summary.description,
        });
      } catch (error) {
        toast.error("Couldn't retitle threads", {
          id: toastId,
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setPending(false);
      }
    },
    [pending, rpc],
  );
  return { pending, retitle };
}
