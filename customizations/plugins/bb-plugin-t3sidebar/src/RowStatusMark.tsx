import {
  experimental_Icon as BbIcon,
  useSidebarThreadRowStatus,
} from "@get-bb/plugin-sdk/app";
import { cn } from "./lib/utils";

const SHOWN_ROW_STATUS_ICONS: ReadonlySet<string> = new Set([
  "AlwaysOnAlive",
  "AlwaysOnStalled",
]);

export function RowStatusMark({ threadId }: { threadId: string }) {
  const status = useSidebarThreadRowStatus(threadId);
  if (!status || !SHOWN_ROW_STATUS_ICONS.has(status.icon)) return null;
  return (
    <span
      role="img"
      title={status.label}
      aria-label={status.label}
      data-t3-row-status=""
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center",
        status.tone === "error" && "text-destructive-text",
        status.tone === "success" && "text-success-foreground",
      )}
    >
      <BbIcon name={status.icon} className="size-3.5" aria-hidden />
    </span>
  );
}
