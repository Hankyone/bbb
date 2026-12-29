import {
  useBbNavigate,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "./components/Icon";
import { cn } from "./lib/utils";
import { RowContextMenu } from "./RowContextMenu";
import { RowStatusMark } from "./RowStatusMark";
import { STATUS_SLOT_CLASS, StatusOrTime } from "./StatusSlot";
import { threadDisplayTitle } from "./inbox";
import { snoozeWakeLabel } from "./lifecycle";

export function SlimRow({
  thread,
  isActive,
  shelf,
  wakeAt,
  now,
  onNavigate,
  onRestore,
}: {
  thread: PluginSidebarThread;
  isActive: boolean;
  shelf: "snoozed" | "settled" | "archived";
  wakeAt: number | null;
  now: number;
  onNavigate: () => void;
  onRestore: () => void;
}) {
  const navigate = useBbNavigate();
  const title = threadDisplayTitle(thread);

  return (
    <RowContextMenu thread={thread}>
      <li className="list-none">
        <div
          className={cn(
            "group/slim relative flex h-8 items-center gap-2 rounded-md px-2.5 text-xs",
            isActive
              ? "bg-sidebar-accent text-sidebar-accent-foreground"
              : "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          )}
        >
          <a
            data-sidebar-thread-shortcut-target=""
            data-sidebar-thread-id={thread.id}
            href="#"
            aria-label={title}
            onClick={(event) => {
              event.preventDefault();
              navigate.toThread(thread.id, {
                split: event.metaKey || event.ctrlKey,
              });
              onNavigate();
            }}
            className="absolute inset-0 cursor-pointer rounded-md"
          />
          <span className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                isActive
                  ? "text-sidebar-accent-foreground"
                  : "text-sidebar-foreground group-hover/slim:text-sidebar-accent-foreground",
              )}
            >
              {title}
            </span>
            <RowStatusMark threadId={thread.id} />
          </span>
          <span
            className={cn(
              STATUS_SLOT_CLASS,
              "pointer-events-none relative tabular-nums text-2xs text-sidebar-foreground",
            )}
          >
            <span className="flex items-center group-hover/slim:opacity-0">
              {shelf === "snoozed" && wakeAt !== null ? (
                snoozeWakeLabel(wakeAt, now)
              ) : (
                <StatusOrTime thread={thread} now={now} contrast={isActive} />
              )}
            </span>
            <button
              type="button"
              aria-label={
                shelf === "snoozed"
                  ? "Wake thread now"
                  : shelf === "archived"
                    ? "Unarchive thread"
                    : "Un-settle thread"
              }
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onRestore();
              }}
              className="pointer-events-auto absolute -right-0.5 top-1/2 -translate-y-1/2 rounded bg-sidebar-accent-foreground/10 p-0.5 text-sidebar-accent-foreground opacity-0 hover:bg-sidebar-accent-foreground/20 hover:text-sidebar-accent-foreground focus-visible:opacity-100 group-hover/slim:opacity-100"
            >
              <Icon
                name={shelf === "snoozed" ? "Clock" : "ArrowTurnBackward"}
                className="size-3.5"
              />
            </button>
          </span>
        </div>
      </li>
    </RowContextMenu>
  );
}
