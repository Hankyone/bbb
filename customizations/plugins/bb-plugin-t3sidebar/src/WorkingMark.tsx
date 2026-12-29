import { cn } from "./lib/utils";
import { useSharedMotion } from "./sharedMotion";
import { ensureWorkingMarkStyles, workingPatternFor } from "./markSprite";

export function WorkingMark({
  threadId,
  label,
  className,
}: {
  threadId: string;
  label?: string;
  className?: string;
}) {
  ensureWorkingMarkStyles();
  return (
    <span
      {...(label ? { role: "img", "aria-label": label } : {})}
      data-t3-mark={workingPatternFor(threadId)}
      className={cn("t3-mark", className)}
      {...useSharedMotion()}
    >
      <span className="t3-mark-frames" />
    </span>
  );
}
