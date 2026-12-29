import { desktopQuitStatusSchema } from "@bb/server-contract";
import { readServerMovedHostName } from "./server-moved.js";
import type { ServerProbeFetch } from "./server-probe.js";

const QUIT_STATUS_TIMEOUT_MS = 3_000;

export type DesktopQuitRisk =
  | { kind: "agents"; count: number | null }
  | { kind: "connection"; toHostName: string };

interface ReadDesktopQuitRiskArgs {
  fetchImpl?: ServerProbeFetch;
  findMachineService(): Promise<string | null>;
  serverUrl: string;
}

interface DesktopQuitPrompt {
  canDisable: boolean;
  detail: string;
  message: string;
}

interface QuitEvent {
  preventDefault(): void;
}

interface DesktopQuitDependencies {
  readRisk(): Promise<DesktopQuitRisk | null>;
  confirm(risk: DesktopQuitRisk): Promise<{
    quit: boolean;
    dontAskAgain: boolean;
  }>;
  disableConfirmation(): Promise<void>;
  finishQuit(): Promise<void>;
  quitApplication(): void;
  requestQuit(): void;
  onError(error: unknown): void;
}

export async function readDesktopQuitRisk(
  args: ReadDesktopQuitRiskArgs,
): Promise<DesktopQuitRisk | null> {
  const fetchImpl = args.fetchImpl ?? globalThis.fetch;
  const response = await fetchImpl(
    new URL("/api/v1/system/quit-status", args.serverUrl).toString(),
    { signal: AbortSignal.timeout(QUIT_STATUS_TIMEOUT_MS) },
  );
  const toHostName = await readServerMovedHostName(response);
  if (toHostName !== null) {
    return (await args.findMachineService()) === null
      ? { kind: "connection", toHostName }
      : null;
  }
  if (!response.ok) {
    throw new Error(`Quit status request failed: ${response.status}`);
  }
  const status = desktopQuitStatusSchema.parse(await response.json());
  return status.confirmDesktopQuit && status.runningAgentCount > 0
    ? { kind: "agents", count: status.runningAgentCount }
    : null;
}

export function formatDesktopQuitPrompt(
  risk: DesktopQuitRisk,
  platform: NodeJS.Platform,
): DesktopQuitPrompt {
  const device = platform === "darwin" ? "Mac" : "computer";
  if (risk.kind === "connection") {
    return {
      canDisable: false,
      detail: "Quitting bb disconnects it and stops any agents working on it.",
      message: `This ${device} stays connected to ${risk.toHostName} only while bb is open`,
    };
  }
  const { count } = risk;
  return {
    canDisable: true,
    detail: `Quitting bb stops ${count === 1 ? "it" : "them"}.`,
    message:
      count === null
        ? `Agents may be working on this ${device}'s bb server`
        : `${count} agent${count === 1 ? " is" : "s are"} working on this ${device}'s bb server`,
  };
}

export function createDesktopQuitController(deps: DesktopQuitDependencies) {
  let phase: "idle" | "checking" | "stopping" | "ready" = "idle";
  let bypass = false;
  let generation = 0;

  async function proceed(token: number): Promise<void> {
    try {
      if (!bypass) {
        let risk: DesktopQuitRisk | null = { kind: "agents", count: null };
        try {
          risk = await deps.readRisk();
        } catch (error) {
          deps.onError(error);
        }
        if (token !== generation) return;
        if (risk !== null) {
          const decision = await deps.confirm(risk);
          if (token !== generation) return;
          if (!decision.quit) {
            phase = "idle";
            return;
          }
          if (decision.dontAskAgain) {
            try {
              await deps.disableConfirmation();
            } catch (error) {
              deps.onError(error);
            }
          }
        }
      }
      if (token !== generation) return;
      phase = "stopping";
      try {
        await deps.finishQuit();
      } finally {
        phase = "ready";
        deps.quitApplication();
      }
    } catch (error) {
      if (phase === "checking") phase = "idle";
      deps.onError(error);
    }
  }

  return {
    shouldCloseWindow(
      platform: NodeJS.Platform,
      isLastWindow: boolean,
    ): boolean {
      if (
        platform === "darwin" ||
        !isLastWindow ||
        phase === "ready" ||
        phase === "stopping"
      )
        return true;
      deps.requestQuit();
      return false;
    },
    beforeQuit(event: QuitEvent): void {
      if (phase === "ready") return;
      event.preventDefault();
      if (phase !== "idle") return;
      phase = "checking";
      void proceed(++generation);
    },
    bypassConfirmation(): void {
      bypass = true;
      if (phase === "checking") {
        phase = "idle";
        generation++;
      }
    },
    restoreConfirmation(): void {
      bypass = false;
    },
  };
}
