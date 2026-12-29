import { open, readFile } from "node:fs/promises";
import {
  LOCAL_BASH_TASK_TYPE,
  backgroundTaskItemStatus,
  type DeltaPresentation,
  type ThreadDelta,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";

const EXIT_POLL_MS = 1_000;
const TERMINAL_CHECK_MS = 30_000;
const MAX_WAKE_ATTEMPTS = 30;
const WAKE_OUTPUT_BYTES = 8 * 1024;
const TITLE_LENGTH = 160;

export const piBackgroundCommandSchema = z.object({
  toolCallId: z.string().min(1),
  terminalId: z.string().min(1),
  command: z.string(),
  outputPath: z.string().min(1),
  exitPath: z.string().min(1),
});
type PiBackgroundCommand = z.infer<typeof piBackgroundCommandSchema>;

interface WatchedCommand extends PiBackgroundCommand {
  checking: boolean;
  exitCode: number | null;
  nextTerminalCheckAt: number;
  wakeAttempts: number;
}

interface PiBackgroundCommandsOptions {
  emit: (threadId: string, deltas: ThreadDelta[]) => void;
  wake: (threadId: string, text: string) => Promise<void>;
  isTerminalOpen: (threadId: string, terminalId: string) => Promise<boolean>;
  pollMs?: number;
  terminalCheckMs?: number;
}

function title(command: string): string {
  return (
    command.replace(/\s+/g, " ").trim().slice(0, TITLE_LENGTH) || "Command"
  );
}

function presentation(command: PiBackgroundCommand): DeltaPresentation {
  return {
    label: {
      pending: "Running background command",
      completed: "Background command finished",
    },
    icon: { glyph: "Terminal" },
    title: title(command.command),
  };
}

function taskDelta(
  command: PiBackgroundCommand,
  taskStatus: "running" | "completed" | "failed" | "stopped",
): ThreadDelta {
  const status = backgroundTaskItemStatus(taskStatus);
  const shared = {
    key: {
      providerItemId: `background-command:${command.terminalId}`,
      parentRef: command.toolCallId,
    },
    item: {
      type: "backgroundTask" as const,
      familyId: command.terminalId,
      taskType: LOCAL_BASH_TASK_TYPE,
      description: title(command.command),
      status,
      taskStatus,
      skipTranscript: false,
      outputFile: command.outputPath,
    },
    presentation: presentation(command),
  };
  return taskStatus === "running"
    ? { kind: "item.open", ...shared }
    : { kind: "item.close", status, ...shared };
}

async function readExitCode(path: string): Promise<number | null> {
  try {
    const saved = (await readFile(path, "utf8")).trim();
    return /^\d+$/.test(saved) ? Number(saved) : null;
  } catch {
    return null;
  }
}

async function readOutputTail(path: string): Promise<string> {
  try {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const length = Math.min(size, WAKE_OUTPUT_BYTES);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, size - length);
      const text = buffer.subarray(0, bytesRead).toString("utf8").trim();
      return size > length ? `[Earlier output omitted]\n${text}` : text;
    } finally {
      await file.close();
    }
  } catch {
    return "";
  }
}

async function wakeText(command: WatchedCommand): Promise<string> {
  const output = await readOutputTail(command.outputPath);
  return [
    `Background command finished with exit code ${command.exitCode}: ${title(command.command)}`,
    `Terminal: ${command.terminalId}`,
    `Output file: ${command.outputPath}`,
    "",
    output || "(no output)",
  ].join("\n");
}

export class PiBackgroundCommands {
  private readonly threads = new Map<string, Map<string, WatchedCommand>>();
  private readonly pollMs: number;
  private readonly terminalCheckMs: number;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly options: PiBackgroundCommandsOptions) {
    this.pollMs = options.pollMs ?? EXIT_POLL_MS;
    this.terminalCheckMs = options.terminalCheckMs ?? TERMINAL_CHECK_MS;
  }

  watch(threadId: string, command: PiBackgroundCommand): void {
    const commands = this.threads.get(threadId) ?? new Map();
    if (commands.has(command.terminalId)) return;
    commands.set(command.terminalId, {
      ...command,
      checking: false,
      exitCode: null,
      nextTerminalCheckAt: Date.now() + this.terminalCheckMs,
      wakeAttempts: 0,
    });
    this.threads.set(threadId, commands);
    this.options.emit(threadId, [taskDelta(command, "running")]);
    this.timer ??= setInterval(() => this.poll(), this.pollMs);
    this.timer.unref?.();
  }

  forgetThread(threadId: string): void {
    this.threads.delete(threadId);
    this.stopWhenEmpty();
  }

  private poll(): void {
    for (const [threadId, commands] of this.threads) {
      for (const command of commands.values()) {
        if (command.checking) continue;
        command.checking = true;
        void this.check(threadId, command).finally(() => {
          command.checking = false;
        });
      }
    }
  }

  private isWatched(threadId: string, command: WatchedCommand): boolean {
    return this.threads.get(threadId)?.get(command.terminalId) === command;
  }

  private async check(
    threadId: string,
    command: WatchedCommand,
  ): Promise<void> {
    if (command.exitCode === null) {
      const exitCode = await readExitCode(command.exitPath);
      if (!this.isWatched(threadId, command)) return;
      if (exitCode === null) {
        await this.checkTerminal(threadId, command);
        return;
      }
      command.exitCode = exitCode;
      this.options.emit(threadId, [
        taskDelta(command, exitCode === 0 ? "completed" : "failed"),
      ]);
    }
    const text = await wakeText(command);
    if (!this.isWatched(threadId, command)) return;
    command.wakeAttempts += 1;
    try {
      await this.options.wake(threadId, text);
      this.forget(threadId, command);
    } catch {
      if (command.wakeAttempts >= MAX_WAKE_ATTEMPTS) {
        this.forget(threadId, command);
      }
    }
  }

  private async checkTerminal(
    threadId: string,
    command: WatchedCommand,
  ): Promise<void> {
    if (Date.now() < command.nextTerminalCheckAt) return;
    const open = await this.options
      .isTerminalOpen(threadId, command.terminalId)
      .catch(() => true);
    command.nextTerminalCheckAt = Date.now() + this.terminalCheckMs;
    if (open || !this.isWatched(threadId, command)) return;
    if ((await readExitCode(command.exitPath)) !== null) return;
    if (!this.isWatched(threadId, command)) return;
    this.forget(threadId, command);
    this.options.emit(threadId, [taskDelta(command, "stopped")]);
  }

  private forget(threadId: string, command: WatchedCommand): void {
    if (!this.isWatched(threadId, command)) return;
    const commands = this.threads.get(threadId);
    commands?.delete(command.terminalId);
    if (commands?.size === 0) this.threads.delete(threadId);
    this.stopWhenEmpty();
  }

  private stopWhenEmpty(): void {
    if (this.threads.size > 0 || this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
