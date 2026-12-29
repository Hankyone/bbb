import { useCallback } from "react";
import type { HostPlatform } from "@bb/domain";
import type { TimelineWorkflowWorkRow } from "@bb/server-contract";
import { appToast } from "@/components/ui/app-toast";
import {
  DEFAULT_TERMINAL_COLS,
  DEFAULT_TERMINAL_ROWS,
} from "@/components/thread/terminal/useThreadTerminalController";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { useHosts } from "@/hooks/queries/host-queries";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { sdk } from "@/lib/sdk";

const TERMINAL_TITLE_MAX_LENGTH = 40;

function quotePosix(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/['‘’‚‛]/gu, "$&$&")}'`;
}

export function followOutputFileCommand(
  platform: HostPlatform,
  outputFile: string,
): string {
  return platform === "win32"
    ? `Get-Content -LiteralPath ${quotePowerShell(outputFile)} -Wait`
    : `tail -n +1 -F ${quotePosix(outputFile)}`;
}

function outputTerminalTitle(description: string): string {
  const singleLine = description.replace(/\s+/gu, " ").trim();
  return singleLine.length > TERMINAL_TITLE_MAX_LENGTH
    ? `${singleLine.slice(0, TERMINAL_TITLE_MAX_LENGTH - 1)}…`
    : singleLine;
}

export type OpenCommandOutput = (row: TimelineWorkflowWorkRow) => void;

export function useCommandOutputTerminal(thread: {
  id: string;
  environmentId: string | null;
}): OpenCommandOutput | null {
  const environment = useEnvironment(thread.environmentId).data;
  const hosts = useHosts({ enabled: environment !== undefined }).data;
  const { openTerminal } = useAppNavigationHost();
  const platform =
    hosts?.find((host) => host.id === environment?.hostId)?.platform ?? null;
  const threadId = thread.id;
  const open = useCallback(
    (row: TimelineWorkflowWorkRow) => {
      if (platform === null || row.outputFile === null) {
        return;
      }
      const outputFile = row.outputFile;
      void sdk.terminals
        .create({
          cols: DEFAULT_TERMINAL_COLS,
          rows: DEFAULT_TERMINAL_ROWS,
          scope: { kind: "thread", threadId },
          start: {
            mode: "command",
            command: followOutputFileCommand(platform, outputFile),
          },
          title: outputTerminalTitle(row.description),
        })
        .then((session) => {
          openTerminal(session);
        })
        .catch((error: unknown) => {
          appToast.error(
            getMutationErrorMessage({
              error,
              fallbackMessage: "Could not open the command output.",
              lifecycleOperation: "open_terminal",
            }),
          );
        });
    },
    [openTerminal, platform, threadId],
  );
  return platform === null || platform === "unknown" ? null : open;
}
