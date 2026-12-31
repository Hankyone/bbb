import { memo, useMemo, useEffect } from "react";
import {
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  useBbNavigate,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Icon, type IconName } from "./components/Icon";
import { cn } from "./lib/utils";
import { RowContextMenu } from "./RowContextMenu";
import { ProviderGlyph } from "./ProviderGlyph";
import { RowStatusMark } from "./RowStatusMark";
import { ProjectIcon } from "./ProjectIcon";
import { ChildThreadList, ChildThreadsToggle } from "./ChildThreads";
import { cardStatus, childRows, isOver, placeOf } from "./cardStatus";
import { useRecapStatuses } from "./recapStatus";
import {
  FitLine,
  PlaceText,
  quietText,
  StateMark,
  statusTitle,
  StatusText,
} from "./StatusLine";
import { CardCorner, STATUS_SLOT_CLASS } from "./StatusSlot";
import { threadDisplayTitle } from "./inbox";
import { useThreadExpanded } from "./useSidebarPreferences";
import { resolveSnoozePresets } from "./lifecycle";
import { useLifecycleThreadActions } from "./threadActions";
import { useThreadPullRequest } from "./threadPullRequest";

export const ThreadCard = memo(function ThreadCard({
  thread,
  childThreads: children,
  projectName,
  groupName,
  projectId,
  usualHost,
  usualBranch,
  isActive,
  activeThreadId,
  canPark,
  onNavigate,
  onSettle,
  onSnooze,
  now,
  showHairline = false,
}: {
  thread: PluginSidebarThread;
  childThreads: readonly PluginSidebarThread[];
  projectName: string | null;
  groupName: string | null;
  projectId?: string | null;
  usualHost: string | null;
  usualBranch: string | null;
  isActive: boolean;
  activeThreadId: string | null;
  canPark: boolean;
  onNavigate: () => void;
  onSettle: (threadId: string) => void;
  onSnooze: (threadId: string, snoozedUntil: number) => void;
  now: number;
  showHairline?: boolean;
}) {
  const navigate = useBbNavigate();
  const lifecycleActions = useLifecycleThreadActions(thread);
  const { splitProps, layout } = useSidebarThreadSplit(thread.id);

  const recaps = useRecapStatuses(
    useMemo(
      () => [thread.id, ...children.map((child) => child.id)],
      [thread.id, children],
    ),
  );
  const status = cardStatus(thread, recaps[thread.id]);
  const rows = useMemo(() => childRows(children, recaps), [children, recaps]);
  const usualPlace = useMemo(
    () => ({ host: usualHost, branch: usualBranch }),
    [usualHost, usualBranch],
  );
  const place = placeOf(thread, usualPlace);
  const title = threadDisplayTitle(thread);
  const hasChildren = rows.length > 0;
  const hasOwnLine = !hasChildren || !isOver(status);

  const hasActiveChild = useMemo(
    () =>
      Boolean(activeThreadId && children.some((c) => c.id === activeThreadId)),
    [children, activeThreadId],
  );

  const { isExpanded, setIsExpanded } = useThreadExpanded(thread.id);

  useEffect(() => {
    if (hasActiveChild) {
      setIsExpanded(true);
    }
  }, [hasActiveChild, setIsExpanded]);

  useEffect(() => {
    if (!isExpanded) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsExpanded(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isExpanded, setIsExpanded]);

  const lineClass = cn(
    "pointer-events-none relative flex items-center gap-1.5 text-2xs",
    isActive
      ? "text-sidebar-accent-foreground"
      : "text-sidebar-foreground group-hover/card:text-sidebar-accent-foreground",
  );

  return (
    <RowContextMenu thread={thread}>
      <li
        className="group/row list-none"
        data-card-row=""
        {...(isActive ? { "data-active": "" } : {})}
      >
        <div
          className={cn(
            "relative rounded-md px-2.5 py-2 transition-colors",
            !hasActiveChild && "group/card",
            isActive
              ? "bg-sidebar-accent text-sidebar-accent-foreground"
              : !hasActiveChild &&
                  "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
            !isActive && layout !== null && "bg-sidebar-accent/30",
          )}
        >
          <a
            data-sidebar-thread-shortcut-target=""
            data-sidebar-thread-id={thread.id}
            href="#"
            aria-label={title}
            title={statusTitle(title, status, place.full)}
            {...splitProps}
            onClick={(event) => {
              event.preventDefault();
              navigate.toThread(thread.id, {
                split: event.metaKey || event.ctrlKey,
              });
              onNavigate();
            }}
            className="absolute inset-0 cursor-pointer rounded-md"
          />

          <div className="pointer-events-none relative flex h-5 items-center gap-1.5">
            <ProjectIcon projectId={projectId} projectName={projectName} />
            <span
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1.5 text-2xs font-medium",
                isActive
                  ? "text-sidebar-accent-foreground"
                  : "text-sidebar-foreground group-hover/card:text-sidebar-accent-foreground",
              )}
            >
              <span className="min-w-0 truncate">{projectName ?? " "}</span>
              {groupName ? (
                <span className="t3-group-tag">{groupName}</span>
              ) : null}
            </span>
            {canPark ? (
              <span className="pointer-events-auto hidden items-center gap-0.5 group-hover/card:flex">
                <ParkButton
                  label="Snooze until tomorrow"
                  icon="Clock"
                  onActivate={() =>
                    onSnooze(
                      thread.id,
                      resolveSnoozePresets(new Date())[2]!.snoozedUntil,
                    )
                  }
                />
                <ParkButton
                  label="Settle thread"
                  icon="Check"
                  onActivate={() => {
                    onSettle(thread.id);
                    lifecycleActions.archive();
                  }}
                />
              </span>
            ) : null}
            <span
              className={cn(
                STATUS_SLOT_CLASS,
                canPark && "group-hover/card:hidden",
              )}
            >
              <CardCorner
                thread={thread}
                now={now}
                contrast={isActive}
                state={status.state}
              />
            </span>
          </div>

          <div className="pointer-events-none relative mt-0.5 flex items-center gap-1.5 text-sm">
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                status.state === "done" && !thread.isUnread && !isActive
                  ? quietText(false)
                  : isActive
                    ? "text-sidebar-accent-foreground"
                    : "text-sidebar-foreground group-hover/card:text-sidebar-accent-foreground",
                thread.isUnread && "font-medium",
              )}
            >
              {title}
            </span>
            <RowStatusMark threadId={thread.id} />
          </div>

          {hasOwnLine ? (
            <div className={cn(lineClass, "mt-0.5 h-4")}>
              {status.state === "working" ? null : (
                <StateMark state={status.state} threadId={thread.id} />
              )}
              <FitLine>
                <StatusText status={status} contrast={isActive} />
                <PlaceText place={place.unusual} contrast={isActive} />
              </FitLine>
              <PullRequestLink thread={thread} />
              <ProviderGlyph
                providerId={thread.providerId}
                contrast={isActive}
              />
            </div>
          ) : null}

          {hasChildren ? (
            <div
              className={cn(
                lineClass,
                "-mb-2 -mt-1.5 [@media(pointer:coarse)]:-mt-1",
                "[@media(pointer:coarse)]:[&>:not(button)]:-translate-y-1",
              )}
            >
              <ChildThreadsToggle
                rows={rows}
                threadId={thread.id}
                isExpanded={isExpanded}
                contrast={isActive}
                place={hasOwnLine ? "" : place.unusual}
                onToggle={() => setIsExpanded(!isExpanded)}
              />
              {hasOwnLine ? null : (
                <>
                  <PullRequestLink thread={thread} />
                  <ProviderGlyph
                    providerId={thread.providerId}
                    contrast={isActive}
                  />
                </>
              )}
            </div>
          ) : null}

          {isExpanded && hasChildren ? (
            <ChildThreadList
              rows={rows}
              activeThreadId={activeThreadId}
              isParentActive={isActive}
              usualPlace={usualPlace}
              onNavigate={onNavigate}
            />
          ) : null}
        </div>
        {showHairline ? (
          <div
            data-card-hairline=""
            aria-hidden="true"
            className={cn(
              "pointer-events-none mx-2.5 h-px bg-sidebar-border/40 transition-opacity duration-150",
              "group-hover/row:opacity-0",
              isActive && "opacity-0",
            )}
          />
        ) : null}
      </li>
    </RowContextMenu>
  );
});

function PullRequestLink({ thread }: { thread: PluginSidebarThread }) {
  const pullRequest = useThreadPullRequest(thread);
  if (!pullRequest) return null;
  return (
    <a
      href={pullRequest.url}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => event.stopPropagation()}
      title={pullRequest.title}
      className={cn(
        "pointer-events-auto relative shrink-0 font-mono hover:underline",
        pullRequest.state === "merged"
          ? "text-[color:var(--pr-merged)]"
          : pullRequest.attention === "checks_failed" ||
              pullRequest.attention === "conflicts"
            ? "text-destructive-text"
            : pullRequest.attention === "ready_to_merge"
              ? "text-success-foreground"
              : "text-sidebar-foreground",
      )}
    >
      #{pullRequest.number}
    </a>
  );
}

function ParkButton({
  label,
  icon,
  onActivate,
}: {
  label: string;
  icon: Extract<IconName, "Clock" | "Check">;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onActivate();
      }}
      className={cn(
        "rounded bg-sidebar-accent-foreground/10 p-0.5 text-sidebar-accent-foreground transition-colors",
        "hover:bg-sidebar-accent-foreground/20 hover:text-sidebar-accent-foreground",
      )}
    >
      <Icon name={icon} className="size-3.5" />
    </button>
  );
}
