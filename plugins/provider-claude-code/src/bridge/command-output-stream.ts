import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import type { ClaudeRunningForegroundCommand } from "../delta-translation.js";
import type { ClaudeTaskOutputTail } from "./sdk-session.js";

export const COMMAND_OUTPUT_POLL_INTERVAL_MS = 1_000;
export const COMMAND_OUTPUT_STREAM_LIMIT_BYTES = 512 * 1024;

interface StreamedCommandState {
  readBytes: number;
  streamedBytes: number;
  limitReached: boolean;
}

export function nextCommandOutputChunk(args: {
  readBytes: number;
  tail: ClaudeTaskOutputTail;
}): string | null {
  const newBytes = args.tail.totalBytes - args.readBytes;
  if (newBytes <= 0) {
    return null;
  }
  const tailBytes = Buffer.from(args.tail.output, "utf8");
  if (!args.tail.truncated) {
    return tailBytes.subarray(args.readBytes).toString("utf8") || null;
  }
  if (newBytes <= tailBytes.length) {
    return tailBytes.subarray(tailBytes.length - newBytes).toString("utf8");
  }
  const skipped = newBytes - tailBytes.length;
  return `\n[${skipped} bytes not shown]\n${args.tail.output}`;
}

interface CommandOutputStreamDeps {
  listCommands: () => ClaudeRunningForegroundCommand[];
  isCommandOpen: (toolUseId: string) => boolean;
  readTaskOutput: (taskId: string) => Promise<ClaudeTaskOutputTail | null>;
  sendDeltas: (deltas: ThreadDelta[]) => void;
  intervalMs?: number;
  limitBytes?: number;
}

export class CommandOutputStream {
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private readonly states = new Map<string, StreamedCommandState>();

  constructor(private readonly deps: CommandOutputStreamDeps) {}

  ensureRunning(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      void this.poll();
    }, this.deps.intervalMs ?? COMMAND_OUTPUT_POLL_INTERVAL_MS);
    this.timer.unref?.();
  }

  async poll(): Promise<void> {
    if (this.polling) {
      return;
    }
    this.polling = true;
    try {
      const commands = this.deps.listCommands();
      if (commands.length === 0) {
        this.pause();
        return;
      }
      const liveTaskIds = new Set(commands.map((command) => command.taskId));
      for (const taskId of this.states.keys()) {
        if (!liveTaskIds.has(taskId)) {
          this.states.delete(taskId);
        }
      }
      for (const command of commands) {
        await this.streamCommand(command);
      }
    } finally {
      this.polling = false;
    }
  }

  private pause(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.states.clear();
  }

  private async streamCommand(
    command: ClaudeRunningForegroundCommand,
  ): Promise<void> {
    const state = this.states.get(command.taskId) ?? {
      readBytes: 0,
      streamedBytes: 0,
      limitReached: false,
    };
    this.states.set(command.taskId, state);
    if (state.limitReached) {
      return;
    }
    let tail: ClaudeTaskOutputTail | null;
    try {
      tail = await this.deps.readTaskOutput(command.taskId);
    } catch {
      return;
    }
    if (tail === null) {
      return;
    }
    const chunk = nextCommandOutputChunk({ readBytes: state.readBytes, tail });
    state.readBytes = Math.max(state.readBytes, tail.totalBytes);
    if (chunk === null || !this.deps.isCommandOpen(command.toolUseId)) {
      return;
    }
    const limitBytes =
      this.deps.limitBytes ?? COMMAND_OUTPUT_STREAM_LIMIT_BYTES;
    state.streamedBytes += Buffer.byteLength(chunk, "utf8");
    const text =
      state.streamedBytes > limitBytes
        ? `${chunk}\n[Live output paused. The full result appears when the command finishes.]\n`
        : chunk;
    state.limitReached = state.streamedBytes > limitBytes;
    this.deps.sendDeltas([
      {
        kind: "item.outputDelta",
        key: {
          providerItemId: command.toolUseId,
          ...(command.parentRef === undefined
            ? {}
            : { parentRef: command.parentRef }),
        },
        channel: "command",
        text,
      },
    ]);
  }
}
