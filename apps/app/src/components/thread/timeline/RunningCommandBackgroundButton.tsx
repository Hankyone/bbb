import type { TimelineViewWorkRow } from "@bb/thread-view";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { appToast } from "@/components/ui/app-toast";
import { useBackgroundThreadCommands } from "@/hooks/mutations/thread-runtime-mutations";
import { useThreadProvider } from "../thread-provider-context.js";

interface RunningCommandBackgroundButtonProps {
  row: Extract<TimelineViewWorkRow, { workKind: "command" }>;
}

export function RunningCommandBackgroundButton({
  row,
}: RunningCommandBackgroundButtonProps) {
  const { supportsCommandBackground } = useThreadProvider();
  if (!supportsCommandBackground || row.status !== "pending") {
    return null;
  }
  return <BackgroundCommandsButton threadId={row.threadId} />;
}

function BackgroundCommandsButton({ threadId }: { threadId: string }) {
  const backgroundCommands = useBackgroundThreadCommands();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 cursor-pointer px-2"
      disabled={backgroundCommands.isPending}
      onClick={() => {
        backgroundCommands.mutate(threadId, {
          onSuccess: (result) => {
            if (result.backgrounded === 0) {
              appToast.message("The command already finished");
            }
          },
        });
      }}
    >
      <Icon name="Minimize2" />
      Move to background
    </Button>
  );
}
