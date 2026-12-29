import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { FROZEN_TITLES_CHANNEL, type t3sidebarRpcContract } from "./contract";

export interface FrozenTitlesApi {
  frozen: ReadonlySet<string>;
  setFrozen(threadId: string, frozen: boolean): void;
}

export const FrozenTitlesContext = createContext<FrozenTitlesApi>({
  frozen: new Set(),
  setFrozen: () => {},
});

export function useFrozenTitlesState(): FrozenTitlesApi {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const [frozen, setFrozenIds] = useState<ReadonlySet<string>>(() => new Set());
  const requestSeq = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const { threadIds } = await rpc.call("listFrozenTitles", {});
      if (seq === requestSeq.current) setFrozenIds(new Set(threadIds));
    } catch {}
  }, [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useRealtime(FROZEN_TITLES_CHANNEL, () => {
    void refresh();
  });

  const setFrozen = useCallback(
    (threadId: string, next: boolean) => {
      requestSeq.current++;
      setFrozenIds((current) => {
        const updated = new Set(current);
        if (next) updated.add(threadId);
        else updated.delete(threadId);
        return updated;
      });
      void rpc.call("setTitleFrozen", { threadId, frozen: next }).catch(() => {
        toast.error(
          next ? "Couldn't freeze the title" : "Couldn't unfreeze the title",
        );
        void refresh();
      });
    },
    [refresh, rpc],
  );

  return useMemo(() => ({ frozen, setFrozen }), [frozen, setFrozen]);
}
