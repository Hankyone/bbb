import { useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Icon } from "./components/Icon";
import { cn } from "./lib/utils";
import {
  placeOf,
  splitChildRows,
  summaryParts,
  type ChildRow,
  type UsualPlace,
} from "./cardStatus";
import { threadDisplayTitle } from "./inbox";
import { statusAccentTextClass } from "./StatusGlyph";
import { isJustFinished } from "./threadActivity";
import { RowContextMenu } from "./RowContextMenu";
import {
  FitLine,
  PlaceText,
  quietText,
  StateMark,
  statusTitle,
  StatusText,
  SummaryText,
} from "./StatusLine";

export function ChildThreadsToggle({
  rows,
  threadId,
  isExpanded,
  contrast,
  place,
  onToggle,
}: {
  rows: readonly ChildRow[];
  threadId: string;
  isExpanded: boolean;
  contrast: boolean;
  place: string;
  onToggle: () => void;
}) {
  const first = rows[0]!;
  const parts = summaryParts(rows);
  const hasNew = rows.some(({ thread }) => isJustFinished(thread));
  return (
    <>
      <StateMark
        state={first.status.state}
        threadId={threadId}
        isNew={hasNew}
        contrast={contrast}
      />
      <FitLine>
        <SummaryText
          parts={parts}
          className={cn(
            hasNew
              ? statusAccentTextClass(contrast, true)
              : first.status.state !== "needs_you" &&
                  first.status.state !== "failed" &&
                  quietText(contrast),
          )}
        />
        <PlaceText place={place} contrast={contrast} />
      </FitLine>
      <button
        type="button"
        data-t3-children-toggle=""
        aria-expanded={isExpanded}
        aria-label={`Child threads: ${parts.join(", ")}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onToggle();
        }}
        className={cn(
          "group/toggle pointer-events-auto -mr-[9px] flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center",
          "relative isolate before:absolute before:inset-1 before:-z-10 before:rounded-md before:transition-colors",
          "hover:before:bg-sidebar-accent-foreground/10 focus-visible:outline-2 focus-visible:outline-sidebar-ring",
          "[@media(pointer:coarse)]:-mr-2.5 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:justify-end [@media(pointer:coarse)]:pb-2 [@media(pointer:coarse)]:pr-2.5",
        )}
      >
        <Icon
          name="ChevronDown"
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 opacity-70 transition-[transform,opacity] duration-150 group-hover/toggle:opacity-100",
            isExpanded && "rotate-180",
          )}
        />
      </button>
    </>
  );
}

export function ChildThreadList({
  rows,
  activeThreadId,
  isParentActive,
  usualPlace,
  onNavigate,
}: {
  rows: readonly ChildRow[];
  activeThreadId: string | null;
  isParentActive: boolean;
  usualPlace: UsualPlace;
  onNavigate: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const { shown, rest } = splitChildRows(rows, activeThreadId);
  return (
    <div
      className="pointer-events-auto relative z-10 ml-2 mt-1 flex flex-col border-l border-sidebar-border pl-1.5"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {(showAll ? rows : shown).map((row) => (
        <ChildThreadRow
          key={row.thread.id}
          row={row}
          isActive={row.thread.id === activeThreadId}
          isParentActive={isParentActive}
          usualPlace={usualPlace}
          onNavigate={onNavigate}
        />
      ))}
      {rest.length > 0 ? (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
          className={cn(
            "flex h-7 cursor-pointer items-center rounded-md px-2 text-left text-2xs transition-colors [@media(pointer:coarse)]:h-10",
            isParentActive
              ? "text-sidebar-accent-foreground/75 hover:bg-sidebar-accent-foreground/10 hover:text-sidebar-accent-foreground"
              : "text-sidebar-foreground/75 hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground",
          )}
        >
          {showAll ? (
            "Show fewer"
          ) : (
            <FitLine>
              <SummaryText parts={summaryParts(rest, true)} />
            </FitLine>
          )}
        </button>
      ) : null}
    </div>
  );
}

function ChildThreadRow({
  row: { thread, status },
  isActive,
  isParentActive,
  usualPlace,
  onNavigate,
}: {
  row: ChildRow;
  isActive: boolean;
  isParentActive: boolean;
  usualPlace: UsualPlace;
  onNavigate: () => void;
}) {
  const navigate = useBbNavigate();
  const contrast = isActive || isParentActive;
  const title = threadDisplayTitle(thread);
  const place = placeOf(thread, usualPlace);
  return (
    <RowContextMenu thread={thread}>
      <button
        type="button"
        data-sidebar-thread-id={thread.id}
        data-t3-child-row=""
        title={statusTitle(title, status, place.full)}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          navigate.toThread(thread.id);
          onNavigate();
        }}
        className={cn(
          "flex w-full cursor-pointer flex-col justify-center gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : isParentActive
              ? "text-sidebar-accent-foreground hover:bg-sidebar-accent-foreground/10 hover:text-sidebar-accent-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground",
        )}
      >
        <span
          className={cn(
            "w-full truncate text-xs",
            (isActive || thread.isUnread) && "font-medium",
            isJustFinished(thread)
              ? statusAccentTextClass(contrast, true)
              : status.state === "done" && !thread.isUnread && !isActive
                ? quietText(contrast)
                : contrast
                  ? "text-sidebar-accent-foreground"
                  : "text-sidebar-foreground",
          )}
        >
          {title}
        </span>
        <span className="flex h-4 w-full items-center gap-1.5 text-2xs">
          <StateMark
            state={status.state}
            threadId={thread.id}
            isNew={isJustFinished(thread)}
            contrast={contrast}
          />
          <FitLine>
            <StatusText status={status} contrast={contrast} />
            <PlaceText place={place.unusual} contrast={contrast} />
          </FitLine>
        </span>
      </button>
    </RowContextMenu>
  );
}
