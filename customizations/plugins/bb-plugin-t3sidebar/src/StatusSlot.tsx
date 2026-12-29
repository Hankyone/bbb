import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Icon } from "./components/Icon";
import {
  StatusGlyph,
  hasStatusGlyph,
  statusAccentTextClass,
} from "./StatusGlyph";
import { StateMark } from "./StatusLine";
import { cn } from "./lib/utils";
import { relativeTimeLabel } from "./relative-time";
import type { CardState } from "./cardStatus";
import { isJustFinished } from "./threadActivity";

export const STATUS_SLOT_CLASS = "flex w-11 shrink-0 items-center justify-end";

export const TRAILING_GLYPH_BOX_CLASS =
  "flex size-3.5 shrink-0 items-center justify-center";

interface SlotProps {
  thread: PluginSidebarThread;
  now: number;
  contrast?: boolean;
}

export function CardCorner({
  state,
  ...slot
}: SlotProps & { state: CardState }) {
  const { thread, contrast = false } = slot;
  const draft =
    thread.indicator === "draft" || thread.indicator === "working-draft" ? (
      <StatusGlyph
        indicator={thread.indicator}
        label={thread.indicatorLabel}
        contrast={contrast}
        threadId={thread.id}
      />
    ) : null;
  if (state === "working")
    return (
      <span className="flex items-center gap-1">
        {draft}
        <StateMark state="working" threadId={thread.id} />
      </span>
    );
  if (draft) return draft;
  if (isJustFinished(thread)) {
    const needsYou = state === "needs_you" || state === "failed";
    return (
      <span
        aria-label={thread.indicatorLabel ?? "Thread finished"}
        className={cn(
          "flex items-center gap-0.5 text-2xs font-semibold",
          statusAccentTextClass(contrast, true),
        )}
      >
        {needsYou ? null : (
          <Icon name="CheckCircle" aria-hidden="true" className="size-4" />
        )}
        <span>{needsYou ? "New" : "Done"}</span>
      </span>
    );
  }
  return <ThreadAge {...slot} />;
}

export function StatusOrTime({ thread, now, contrast = false }: SlotProps) {
  if (isJustFinished(thread)) {
    return (
      <Icon
        name="CheckCircle"
        aria-label={thread.indicatorLabel ?? "Thread finished"}
        className={cn("size-4", statusAccentTextClass(contrast, true))}
      />
    );
  }
  if (hasStatusGlyph(thread.indicator)) {
    return (
      <StatusGlyph
        indicator={thread.indicator}
        label={thread.indicatorLabel}
        contrast={contrast}
        threadId={thread.id}
      />
    );
  }
  return <ThreadAge thread={thread} now={now} contrast={contrast} />;
}

export function ThreadAge({ thread, now, contrast = false }: SlotProps) {
  return (
    <span
      className={cn(
        "tabular-nums text-2xs",
        contrast
          ? "text-sidebar-accent-foreground"
          : "text-sidebar-foreground group-hover/card:text-sidebar-accent-foreground group-hover/slim:text-sidebar-accent-foreground",
      )}
    >
      {relativeTimeLabel(thread.latestAttentionAt, now)}
    </span>
  );
}
