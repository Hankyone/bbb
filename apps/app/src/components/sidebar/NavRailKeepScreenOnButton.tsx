import { withSonnerToast } from "@/components/ui/app-toast-runtime";
import { Button } from "@bb/shared-ui/button";
import { useMediaQuery } from "@bb/shared-ui/hooks/use-media-query";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { SIDEBAR_RAIL_BUTTON_CLASS } from "@bb/shared-ui/sidebar-row-classes";
import { setKeepScreenOn, useKeepScreenOnState } from "@/hooks/useKeepScreenOn";

const LABELS = {
  off: "Keep screen on",
  on: "Screen stays on",
  blocked: "Screen can't stay on",
} as const;

export function NavRailKeepScreenOnButton() {
  const isTouchDevice = useMediaQuery("(pointer: coarse)");
  const state = useKeepScreenOnState();
  if (!isTouchDevice) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={LABELS[state]}
      aria-pressed={state !== "off"}
      className={cn(
        SIDEBAR_RAIL_BUTTON_CLASS,
        "my-1 max-md:pointer-coarse:my-0",
        state === "on" && "bg-state-active text-sidebar-foreground",
        state === "blocked" && "text-destructive",
      )}
      onClick={() => {
        void setKeepScreenOn(state === "off").then((next) => {
          if (next === "blocked") {
            withSonnerToast((toast) =>
              toast.error("This browser won't keep the screen on"),
            );
          }
        });
      }}
    >
      <Icon name="Coffee" aria-hidden="true" />
    </Button>
  );
}
