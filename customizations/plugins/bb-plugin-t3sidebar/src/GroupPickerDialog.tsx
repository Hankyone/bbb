import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@bb/shared-ui/dialog";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@bb/shared-ui/command";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

export function GroupPickerDialog({
  thread,
  open,
  onOpenChange,
}: {
  thread: PluginSidebarThread;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const sdk = useSdk();
  const { sections } = useSidebarThreads();
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const name = query.trim();
  const exists = sections.some(
    (section) => section.name.toLowerCase() === name.toLowerCase(),
  );

  const run = async (work: () => Promise<unknown>) => {
    setPending(true);
    try {
      await work();
      onOpenChange(false);
    } catch {
      toast.error("Couldn't change the thread's group");
    } finally {
      setPending(false);
    }
  };
  const assign = (sectionId: string | null) =>
    run(() => sdk.threads.update({ threadId: thread.id, sectionId }));
  const createAndAssign = () =>
    run(async () => {
      const section = await sdk.threadSections.create({ name });
      await sdk.threads.update({ threadId: thread.id, sectionId: section.id });
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Add to group</DialogTitle>
        <Command>
          <CommandInput
            placeholder="Search or name a new group…"
            aria-label="Search or name a new group"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            {name === "" ? <CommandEmpty>No groups yet.</CommandEmpty> : null}
            {sections.map((section) => (
              <CommandItem
                key={section.id}
                value={section.id}
                keywords={[section.name]}
                disabled={pending}
                onSelect={() => void assign(section.id)}
              >
                <span className="flex-1">{section.name}</span>
                {section.id === thread.sectionId ? (
                  <span aria-label="Current group">✓</span>
                ) : null}
              </CommandItem>
            ))}
            {name !== "" && !exists ? (
              <CommandItem
                value={`new:${name}`}
                keywords={[name]}
                disabled={pending}
                onSelect={() => void createAndAssign()}
              >
                New group “{name}”
              </CommandItem>
            ) : null}
            {thread.sectionId !== null ? (
              <CommandItem
                value="remove-from-group"
                keywords={["remove", "ungroup", name]}
                disabled={pending}
                onSelect={() => void assign(null)}
              >
                Remove from group
              </CommandItem>
            ) : null}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
