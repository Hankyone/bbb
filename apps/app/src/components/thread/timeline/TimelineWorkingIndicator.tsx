import { useEffect, useState } from "react";
import type { ThreadExecutionState } from "@bb/domain";
import { getThreadExecutionLabel } from "@bb/client-core";
import { extractThinkingStatusLine } from "@bb/thread-view";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { cn } from "@bb/shared-ui/lib/utils";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow.js";
import { TimelineReasoningDetail } from "./TimelineReasoningDetail.js";
import { TimelineStatusIndicator } from "./TimelineStatusIndicator.js";

const INDICATOR_HEADER_CLASS_NAME = "min-h-7 items-center";

interface TimelineWorkingIndicatorProps {
  label?: string;
  execution?: ThreadExecutionState;
  isThinking?: boolean;
  details?: string;
  reasoningId?: string;
}

export function workingIndicatorLabel({
  label,
  execution,
  now,
  isThinking = false,
  details,
}: Pick<
  TimelineWorkingIndicatorProps,
  "label" | "execution" | "isThinking" | "details"
> & { now?: number }): string {
  if (label !== undefined) {
    return label;
  }
  if (isThinking) {
    return extractThinkingStatusLine(details) ?? "Thinking…";
  }
  if (execution !== undefined) {
    return getThreadExecutionLabel(execution, now);
  }
  return "Working...";
}

export function TimelineWorkingIndicator({
  label,
  execution,
  isThinking = false,
  details,
  reasoningId,
}: TimelineWorkingIndicatorProps) {
  const [now, setNow] = useState(Date.now);
  const executionPhase = execution?.phase;
  const executionStartedAt = execution?.startedAt;
  useEffect(() => {
    if (
      executionPhase === undefined ||
      !["waiting", "retrying", "compacting"].includes(executionPhase)
    )
      return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [executionPhase, executionStartedAt]);
  const resolvedLabel = workingIndicatorLabel({
    label,
    execution,
    now,
    isThinking,
    details,
  });
  const resolvedDetails =
    execution?.phase === "retrying"
      ? details?.replace(/^Reconnecting\.\.\.\s+\d+\/\d+\r?\n/u, "")
      : details;
  const hasDetails = (resolvedDetails?.trim().length ?? 0) > 0;

  if (isThinking || hasDetails) {
    return (
      <div className="mt-4">
        <ExpandableTimelineRow
          reasoningExpansionKey={reasoningId}
          expandable={hasDetails}
          headerClassName={INDICATOR_HEADER_CLASS_NAME}
          title={{
            segments: [
              { text: resolvedLabel, em: false, shimmer: true, truncate: true },
            ],
            decorations: [],
            tone: "default",
            action: null,
            plain: resolvedLabel,
          }}
          renderBody={() => (
            <TimelineReasoningDetail
              text={resolvedDetails ?? ""}
              streaming={isThinking}
            />
          )}
        />
      </div>
    );
  }

  return (
    <TimelineStatusIndicator
      label={<ActivityMotion motion="shine">{resolvedLabel}</ActivityMotion>}
      className={cn("mt-4 flex", INDICATOR_HEADER_CLASS_NAME)}
    />
  );
}
