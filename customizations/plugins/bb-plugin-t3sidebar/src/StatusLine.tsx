import type { ReactNode } from "react";
import { Icon } from "./components/Icon";
import { cn } from "./lib/utils";
import {
  CARD_STATE_LABELS,
  type CardState,
  type CardStatus,
} from "./cardStatus";
import { ensureWorkingMarkStyles } from "./markSprite";
import { statusAccentTextClass } from "./StatusGlyph";
import { WorkingMark } from "./WorkingMark";

const MARK_TONES: Record<CardState, string> = {
  needs_you: "",
  failed: "t3-tone-failed",
  look: "t3-tone-mark",
  working: "t3-tone-mark",
  waiting: "",
  finished: "",
  done: "",
};

export function StateMark({
  state,
  threadId,
  isNew = false,
  contrast = false,
}: {
  state: CardState;
  threadId: string;
  isNew?: boolean;
  contrast?: boolean;
}) {
  ensureWorkingMarkStyles();
  return (
    <span
      data-t3-state={state}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center",
        MARK_TONES[state],
        isNew &&
          (state === "finished" || state === "done") &&
          statusAccentTextClass(contrast, true),
      )}
    >
      <StateShape state={state} threadId={threadId} />
    </span>
  );
}

function StateShape({
  state,
  threadId,
}: {
  state: CardState;
  threadId: string;
}) {
  switch (state) {
    case "working":
      return <WorkingMark threadId={threadId} />;
    case "needs_you":
      return <span className="t3-needs-dot size-2 rounded-full" />;
    case "look":
      return (
        <span className="size-2 rounded-full border-2 border-solid border-current" />
      );
    case "failed":
      return <Icon name="CircleX" aria-hidden="true" className="size-3.5" />;
    case "waiting":
      return <Icon name="Clock" aria-hidden="true" className="size-3" />;
    case "finished":
    case "done":
      return <Icon name="Check" aria-hidden="true" className="size-3" />;
  }
}

export function FitLine({ children }: { children: ReactNode }) {
  return (
    <span
      data-t3-fit=""
      className="flex h-4 min-w-0 flex-1 flex-wrap overflow-hidden text-left leading-4"
    >
      {children}
    </span>
  );
}

export function PlaceText({
  place,
  contrast,
}: {
  place: string;
  contrast: boolean;
}) {
  return place ? (
    <span
      className={cn("ml-auto max-w-[65%] truncate pl-1.5", quietText(contrast))}
    >
      {place}
    </span>
  ) : null;
}

export function SummaryText({
  parts,
  className,
}: {
  parts: readonly string[];
  className?: string;
}) {
  return parts.map((part, index) => (
    <span key={part} className={cn("max-w-full truncate", className)}>
      {index > 0 ? `, ${part}` : part}
    </span>
  ));
}

export function StatusText({
  status,
  contrast,
}: {
  status: CardStatus;
  contrast: boolean;
}) {
  const label = CARD_STATE_LABELS[status.state];
  const stands = status.state === "needs_you" || status.state === "failed";
  return (
    <span className={cn("max-w-full truncate", !stands && quietText(contrast))}>
      {status.phrase.startsWith(label) ? null : (
        <span className="sr-only">{label}: </span>
      )}
      {status.phrase}
    </span>
  );
}

export function quietText(contrast: boolean): string {
  return contrast
    ? "text-sidebar-accent-foreground/75"
    : "text-sidebar-foreground/75 group-hover/card:text-sidebar-accent-foreground/75";
}

export function statusTitle(
  title: string,
  status: CardStatus,
  place: string,
): string {
  const label = CARD_STATE_LABELS[status.state];
  return [
    title,
    status.phrase.startsWith(label)
      ? status.phrase
      : `${label}: ${status.phrase}`,
    place,
  ]
    .filter(Boolean)
    .join("\n");
}
