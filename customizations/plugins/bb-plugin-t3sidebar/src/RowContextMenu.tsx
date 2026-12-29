import { useContext, useState, type ReactNode } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  useBbNavigate,
  useRpc,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { t3sidebarRpcContract } from "./contract";
import { Icon, type IconName } from "./components/Icon";
import { cn } from "./lib/utils";
import { copyThreadReference } from "./copyThreadReference";
import { threadDisplayTitle } from "./inbox";

import { MoveThreadDialog } from "./MoveThreadDialog";
import { GroupPickerDialog } from "./GroupPickerDialog";
import { PersonalProjectIdContext } from "./threadGroups";
import { useLifecycleThreadActions } from "./threadActions";
import { useRetitle } from "./useRetitle";
import { FrozenTitlesContext } from "./useFrozenTitles";

const SUPERSEDE_PENDING_KEY = "bb-supersede-pending";
const SUPERSEDE_FRESH_KEY = "bb-supersede-fresh";

export function RowContextMenu({
  thread,
  children,
}: {
  thread: PluginSidebarThread;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const { retitle } = useRetitle();

  return (
    <>
      <ContextMenu.Root onOpenChange={setMenuOpen}>
        <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
        {menuOpen ? (
          <RowMenu
            thread={thread}
            onRetitle={() => void retitle([thread.id])}
            onMove={() => setMoveOpen(true)}
            onAddToGroup={() => setGroupOpen(true)}
          />
        ) : null}
      </ContextMenu.Root>
      {moveOpen ? (
        <MoveThreadDialog
          thread={thread}
          open={moveOpen}
          onOpenChange={setMoveOpen}
        />
      ) : null}
      {groupOpen ? (
        <GroupPickerDialog
          thread={thread}
          open={groupOpen}
          onOpenChange={setGroupOpen}
        />
      ) : null}
    </>
  );
}

function RowMenu({
  thread,
  onRetitle,
  onMove,
  onAddToGroup,
}: {
  thread: PluginSidebarThread;
  onRetitle: () => void;
  onMove: () => void;
  onAddToGroup: () => void;
}) {
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const lifecycleActions = useLifecycleThreadActions(thread);
  const isPersonal = useContext(PersonalProjectIdContext) === thread.projectId;
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const frozenTitles = useContext(FrozenTitlesContext);
  const titleFrozen = frozenTitles.frozen.has(thread.id);

  const updateThread = (write: Promise<unknown>, failure: string) => {
    void write.catch(() => toast.error(failure));
  };

  const openInFinder = async () => {
    try {
      const result = await rpc.call("openThreadInFinder", {
        threadId: thread.id,
      });
      if (!result.ok) {
        toast.error("Couldn't open Finder", {
          description: result.error ?? "The workspace is not available.",
        });
      }
    } catch {
      toast.error("Couldn't open Finder", {
        description: "The workspace is not available.",
      });
    }
  };

  return (
    <ContextMenu.Portal>
      <ContextMenu.Content
        aria-label="Thread actions"
        className="z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md"
      >
        <Item
          icon="Columns2"
          onSelect={() => navigate.toThread(thread.id, { split: true })}
        >
          Open in split
        </Item>
        <Item icon="FolderOpen" onSelect={() => void openInFinder()}>
          Open in Finder
        </Item>
        <Item
          icon="CopyLink"
          onSelect={() => void copyThreadReference(thread.id)}
        >
          Copy thread reference
        </Item>
        <Item
          icon="ArrowTurnBackward"
          onSelect={() => {
            sessionStorage.setItem(
              SUPERSEDE_PENDING_KEY,
              JSON.stringify({
                threadId: thread.id,
                title: threadDisplayTitle(thread),
                projectId: thread.projectId,
                attachedAt: Date.now(),
              }),
            );
            sessionStorage.setItem(SUPERSEDE_FRESH_KEY, "1");
            sessionStorage.removeItem("bb-supersede-mentioned");
            navigate.toCompose({
              projectId: thread.projectId,
              focusPrompt: true,
            });
          }}
        >
          New parent thread
        </Item>
        <Item icon="ArrowTurnBackward" onSelect={onMove}>
          Move thread…
        </Item>
        {isPersonal ? (
          <Item icon="Layers" onSelect={onAddToGroup}>
            Add to group…
          </Item>
        ) : null}
        <div className="flex items-center gap-0.5">
          <Item
            icon="Edit"
            disabled={titleFrozen}
            className="min-w-0 flex-1"
            onSelect={onRetitle}
          >
            {titleFrozen ? "Title frozen" : "Retitle"}
          </Item>
          <ContextMenu.Item
            aria-label={titleFrozen ? "Unfreeze title" : "Freeze title"}
            title={titleFrozen ? "Unfreeze title" : "Freeze title"}
            onSelect={(event) => {
              event.preventDefault();
              frozenTitles.setFrozen(thread.id, !titleFrozen);
            }}
            className={cn(
              "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none transition-none hover:bg-state-hover hover:text-foreground data-[highlighted]:bg-state-hover data-[highlighted]:text-foreground",
              titleFrozen ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <Icon
              name={titleFrozen ? "Lock" : "LockOpen"}
              className="size-3.5"
              aria-hidden="true"
            />
          </ContextMenu.Item>
        </div>
        <Separator />
        <Item
          icon={thread.isUnread ? "MailOpen" : "Mail"}
          onSelect={() =>
            updateThread(
              thread.isUnread
                ? sdk.threads.markRead({ threadId: thread.id })
                : sdk.threads.markUnread({ threadId: thread.id }),
              thread.isUnread
                ? "Failed to mark thread read"
                : "Failed to mark thread unread",
            )
          }
        >
          {thread.isUnread ? "Mark read" : "Mark unread"}
        </Item>
        <Item
          icon={thread.isPinned ? "PinOff" : "Pin"}
          onSelect={() =>
            updateThread(
              thread.isPinned
                ? sdk.threads.unpin({ threadId: thread.id })
                : sdk.threads.pin({ threadId: thread.id }),
              thread.isPinned
                ? "Failed to unpin thread."
                : "Failed to pin thread.",
            )
          }
        >
          {thread.isPinned ? "Unpin" : "Pin"}
        </Item>
        <Separator />
        {thread.isArchived ? (
          <Item
            icon="ArrowTurnBackward"
            onSelect={() =>
              updateThread(
                rpc.call("unsettle", { threadId: thread.id }),
                "Failed to unarchive thread.",
              )
            }
          >
            Unarchive
          </Item>
        ) : (
          <Item icon="Archive" onSelect={lifecycleActions.archive}>
            Archive
          </Item>
        )}
        <Item
          icon="Delete"
          destructive
          onSelect={lifecycleActions.requestDelete}
        >
          Delete
        </Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}

function Item({
  children,
  icon,
  destructive = false,
  disabled = false,
  className,
  onSelect,
}: {
  children: ReactNode;
  icon: IconName;
  destructive?: boolean;
  disabled?: boolean;
  className?: string;
  onSelect: () => void;
}) {
  return (
    <ContextMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none transition-none data-[disabled]:cursor-default data-[disabled]:text-muted-foreground data-[disabled]:hover:bg-transparent",
        className,
        destructive
          ? "text-destructive-text hover:bg-state-hover data-[highlighted]:bg-state-hover data-[highlighted]:text-destructive-text"
          : "hover:bg-state-hover hover:text-foreground data-[highlighted]:bg-state-hover data-[highlighted]:text-foreground",
      )}
    >
      <Icon name={icon} className="size-4 shrink-0" aria-hidden="true" />
      {children}
    </ContextMenu.Item>
  );
}

function Separator() {
  return <ContextMenu.Separator className="my-1 h-px bg-border" />;
}
