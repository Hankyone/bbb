import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@bb/shared-ui/dialog";
import {
  Command,
  CommandInput,
  CommandList,
  CommandItem,
  CommandEmpty,
} from "@bb/shared-ui/command";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useRpc,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { t3sidebarRpcContract } from "./contract";
import { nestingCandidates } from "./threadNesting";
import { threadDisplayTitle } from "./inbox";

export function MoveThreadDialog({
  thread,
  open,
  onOpenChange,
}: {
  thread: PluginSidebarThread;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { threads } = useSidebarThreads();
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const [pending, setPending] = useState(false);
  const candidates = useMemo(
    () => nestingCandidates(threads, thread.id),
    [threads, thread.id],
  );
  const move = async (parentThreadId: string | null) => {
    setPending(true);
    try {
      await rpc.call("moveThread", { threadId: thread.id, parentThreadId });
      onOpenChange(false);
    } catch {
      toast.error("Couldn't move the thread. Try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Move thread</DialogTitle>
        <Command>
          <CommandInput
            placeholder="Search parent threads…"
            aria-label="Search parent threads"
          />
          <CommandList>
            <CommandEmpty>No matching threads.</CommandEmpty>
            {thread.parentThreadId ? (
              <CommandItem disabled={pending} onSelect={() => void move(null)}>
                Move to inbox
              </CommandItem>
            ) : null}
            {candidates.map((candidate) => (
              <CommandItem
                key={candidate.id}
                value={candidate.id}
                keywords={[threadDisplayTitle(candidate)]}
                disabled={pending}
                onSelect={() => void move(candidate.id)}
              >
                {threadDisplayTitle(candidate)}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
