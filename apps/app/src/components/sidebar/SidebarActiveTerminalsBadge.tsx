import { useState } from "react";
import { Link } from "react-router-dom";
import type {
  TerminalResourceUsage,
  TerminalSession,
} from "@bb/server-contract";
import { Icon } from "@bb/shared-ui/icon";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { formatByteSize } from "@bb/shared-ui/lib/format-byte-size";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import { cn } from "@bb/shared-ui/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";
import { SidebarMenuItem } from "@/components/ui/sidebar.js";
import { useThread } from "@/hooks/queries/thread-queries";
import {
  useActiveTerminalUsage,
  useActiveTerminals,
  useCloseTerminal,
} from "@/hooks/queries/thread-terminal-queries";
import { getThreadLocationPath } from "@/lib/route-paths";

interface SidebarActiveTerminalsBadgeProps {
  onNavigate?: () => void;
}

const CHIP_CLASS = cn(
  "flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-sidebar-border px-2",
  "text-xs font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent",
);

export function SidebarActiveTerminalsBadge({
  onNavigate,
}: SidebarActiveTerminalsBadgeProps) {
  const [open, setOpen] = useState(false);
  const sessions = useActiveTerminals().data?.sessions ?? [];
  const usage = useActiveTerminalUsage({
    enabled: open && sessions.length > 0,
  }).data?.terminals;
  const usageById = new Map(
    (usage ?? []).map((entry) => [entry.terminalId, entry]),
  );
  const totalMemoryBytes =
    usage === undefined
      ? null
      : usage.reduce((total, entry) => total + entry.memoryBytes, 0);

  if (sessions.length === 0) {
    return null;
  }

  const label =
    sessions.length === 1
      ? "1 terminal running"
      : `${sessions.length} terminals running`;

  return (
    <SidebarMenuItem className="flex shrink-0 items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            data-testid="sidebar-active-terminals-badge"
            className={CHIP_CLASS}
          >
            <Icon name="Terminal" className="size-3 text-muted-foreground" />
            {sessions.length}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          mobileTitle={label}
          aria-label={label}
          className="w-80 max-w-[calc(100vw-2rem)] p-0"
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm font-medium leading-5">
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {totalMemoryBytes !== null && totalMemoryBytes > 0 ? (
              <span
                data-testid="sidebar-active-terminals-total-memory"
                className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground"
              >
                {formatByteSize(totalMemoryBytes)}
              </span>
            ) : null}
          </div>
          <ul className="max-h-[min(60vh,24rem)] divide-y divide-border overflow-y-auto">
            {sessions.map((session) => (
              <ActiveTerminalRow
                key={session.id}
                session={session}
                usage={usageById.get(session.id)}
                onNavigate={() => {
                  setOpen(false);
                  onNavigate?.();
                }}
              />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </SidebarMenuItem>
  );
}

function ActiveTerminalRow({
  onNavigate,
  session,
  usage,
}: {
  onNavigate: () => void;
  session: TerminalSession;
  usage: TerminalResourceUsage | undefined;
}) {
  const closeTerminal = useCloseTerminal();

  return (
    <li className="flex items-center gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm leading-5">{session.title}</div>
        {session.threadId === null ? (
          <div className="truncate text-xs leading-4 text-muted-foreground">
            {session.environmentId === null ? "Machine" : "Environment"}{" "}
            terminal
          </div>
        ) : (
          <ActiveTerminalThreadLink
            threadId={session.threadId}
            onNavigate={onNavigate}
          />
        )}
      </div>
      {usage === undefined ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              data-testid="sidebar-active-terminal-memory"
              className="shrink-0 text-xs tabular-nums text-muted-foreground"
            >
              {formatByteSize(usage.memoryBytes)}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {usage.processCount === 1
              ? "Memory used by 1 process"
              : `Memory used by ${usage.processCount} processes`}
          </TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`Stop ${session.title}`}
            disabled={closeTerminal.isPending}
            onClick={() =>
              closeTerminal.mutate({ mode: "force", terminalId: session.id })
            }
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <ActivityMotion
              motion="spin"
              active={closeTerminal.isPending}
              icon={closeTerminal.isPending ? "Loading" : "X"}
              iconClassName="size-3.5"
            />
          </button>
        </TooltipTrigger>
        <TooltipContent>Stop</TooltipContent>
      </Tooltip>
    </li>
  );
}

function ActiveTerminalThreadLink({
  onNavigate,
  threadId,
}: {
  onNavigate: () => void;
  threadId: string;
}) {
  const thread = useThread(threadId).data;
  const title = thread?.title ?? "Untitled thread";

  if (!thread) {
    return (
      <div className="truncate text-xs leading-4 text-muted-foreground">
        {threadId}
      </div>
    );
  }

  return (
    <Link
      to={getThreadLocationPath({ projectId: thread.projectId, threadId })}
      onClick={onNavigate}
      className="block truncate text-xs leading-4 text-muted-foreground hover:text-foreground hover:underline"
    >
      {title}
    </Link>
  );
}
