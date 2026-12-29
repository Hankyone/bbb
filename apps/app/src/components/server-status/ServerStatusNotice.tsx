import type { ReactNode } from "react";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";

export function ServerStatusNotice({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+var(--bb-app-chrome-row-height)+16px)] z-50 flex justify-center px-4">
      <div
        role="status"
        className="pointer-events-auto flex max-w-md items-start gap-2.5 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground shadow-lg"
      >
        <ActivityMotion
          motion="spin"
          active
          icon="Spinner"
          aria-hidden
          iconClassName="mt-0.5 size-4 shrink-0"
        />
        <p>{children}</p>
      </div>
    </div>
  );
}
