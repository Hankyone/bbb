import type { PluginSidebarThreadIndicator } from "@get-bb/plugin-sdk";
import { Icon } from "./components/Icon";
import { cn } from "./lib/utils";
import { WorkingMark } from "./WorkingMark";

export function hasStatusGlyph(
  indicator: PluginSidebarThreadIndicator,
): boolean {
  switch (indicator) {
    case "unread-error":
    case "waiting-for-input":
    case "runtime":
    case "workflow":
    case "background-agent":
    case "plan-mode":
    case "draft":
    case "working-draft":
      return true;
    default:
      return false;
  }
}

export function statusAccentTextClass(
  contrast: boolean,
  sidebar: boolean,
): string {
  if (contrast) return "text-sidebar-accent-foreground";
  if (sidebar) {
    return "text-timeline-accent group-hover/card:text-sidebar-accent-foreground group-hover/slim:text-sidebar-accent-foreground";
  }
  return "text-timeline-accent";
}

export function StatusGlyph({
  indicator,
  label,
  contrast = false,
  threadId,
}: {
  indicator: PluginSidebarThreadIndicator;
  label: string | null;
  contrast?: boolean;
  threadId: string;
}) {
  const shared = "size-[18px] shrink-0";
  const tone = contrast
    ? "text-sidebar-accent-foreground"
    : "text-sidebar-foreground group-hover/card:text-sidebar-accent-foreground group-hover/slim:text-sidebar-accent-foreground";
  const aria = label ?? undefined;

  switch (indicator) {
    case "unread-error":
      return (
        <Icon
          name="CircleX"
          aria-label={aria}
          className={cn(
            shared,
            contrast
              ? "text-sidebar-accent-foreground"
              : "text-destructive-text group-hover/card:text-sidebar-accent-foreground group-hover/slim:text-sidebar-accent-foreground",
          )}
        />
      );
    case "waiting-for-input":
      return (
        <Icon
          name="CircleQuestion"
          aria-label={aria}
          className={cn(shared, tone)}
        />
      );
    case "runtime":
    case "workflow":
    case "background-agent":
    case "plan-mode":
      return (
        <WorkingMark
          threadId={threadId}
          label={aria}
          className="t3-tone-mark"
        />
      );
    case "working-draft":
      return (
        <Icon
          name="Edit"
          aria-label={aria}
          className={cn(shared, statusAccentTextClass(contrast, true))}
        />
      );
    case "draft":
      return (
        <Icon name="Edit" aria-label={aria} className={cn(shared, tone)} />
      );
    default:
      return null;
  }
}
