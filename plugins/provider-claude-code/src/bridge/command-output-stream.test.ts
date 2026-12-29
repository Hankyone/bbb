import { describe, expect, it } from "vitest";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import type { ClaudeRunningForegroundCommand } from "../delta-translation.js";
import {
  CommandOutputStream,
  nextCommandOutputChunk,
} from "./command-output-stream.js";
import type { ClaudeTaskOutputTail } from "./sdk-session.js";

function tail(
  output: string,
  totalBytes = Buffer.byteLength(output, "utf8"),
): ClaudeTaskOutputTail {
  return {
    output,
    totalBytes,
    truncated: totalBytes > Buffer.byteLength(output, "utf8"),
  };
}

describe("nextCommandOutputChunk", () => {
  it("returns only the bytes written since the last read", () => {
    expect(
      nextCommandOutputChunk({ readBytes: 6, tail: tail("line1\nline2\n") }),
    ).toBe("line2\n");
  });

  it("returns nothing when no new output arrived", () => {
    expect(
      nextCommandOutputChunk({ readBytes: 6, tail: tail("line1\n") }),
    ).toBeNull();
  });

  it("slices multi-byte output by bytes, not characters", () => {
    const previous = "héllo\n";
    expect(
      nextCommandOutputChunk({
        readBytes: Buffer.byteLength(previous, "utf8"),
        tail: tail(`${previous}wörld\n`),
      }),
    ).toBe("wörld\n");
  });

  it("takes new bytes from the end of a truncated tail", () => {
    expect(
      nextCommandOutputChunk({
        readBytes: 9_000,
        tail: tail("abcdefghij", 9_004),
      }),
    ).toBe("ghij");
  });

  it("marks skipped output when more arrived than the tail holds", () => {
    expect(
      nextCommandOutputChunk({
        readBytes: 100,
        tail: tail("tail", 20_000),
      }),
    ).toBe("\n[19896 bytes not shown]\ntail");
  });
});

interface StreamHarness {
  stream: CommandOutputStream;
  sent: ThreadDelta[];
  setOutput: (taskId: string, output: string) => void;
  setCommands: (commands: ClaudeRunningForegroundCommand[]) => void;
  closeCommand: (toolUseId: string) => void;
}

function createStreamHarness(limitBytes?: number): StreamHarness {
  const outputs = new Map<string, string>();
  let commands: ClaudeRunningForegroundCommand[] = [];
  const closed = new Set<string>();
  const sent: ThreadDelta[] = [];
  const stream = new CommandOutputStream({
    listCommands: () => commands,
    isCommandOpen: (toolUseId) => !closed.has(toolUseId),
    readTaskOutput: async (taskId) => {
      const output = outputs.get(taskId);
      return output === undefined ? null : tail(output);
    },
    sendDeltas: (deltas) => sent.push(...deltas),
    ...(limitBytes === undefined ? {} : { limitBytes }),
  });
  return {
    stream,
    sent,
    setOutput: (taskId, output) => outputs.set(taskId, output),
    setCommands: (next) => {
      commands = next;
    },
    closeCommand: (toolUseId) => closed.add(toolUseId),
  };
}

describe("CommandOutputStream", () => {
  it("streams each new chunk of a running command to its row", async () => {
    const harness = createStreamHarness();
    harness.setCommands([
      { taskId: "t1", toolUseId: "toolu_1", parentRef: "toolu_agent" },
    ]);
    harness.setOutput("t1", "one\n");
    await harness.stream.poll();
    harness.setOutput("t1", "one\ntwo\n");
    await harness.stream.poll();
    await harness.stream.poll();

    expect(harness.sent).toEqual([
      {
        kind: "item.outputDelta",
        key: { providerItemId: "toolu_1", parentRef: "toolu_agent" },
        channel: "command",
        text: "one\n",
      },
      {
        kind: "item.outputDelta",
        key: { providerItemId: "toolu_1", parentRef: "toolu_agent" },
        channel: "command",
        text: "two\n",
      },
    ]);
  });

  it("sends nothing once the command row has closed", async () => {
    const harness = createStreamHarness();
    harness.setCommands([{ taskId: "t1", toolUseId: "toolu_1" }]);
    harness.setOutput("t1", "done\n");
    harness.closeCommand("toolu_1");
    await harness.stream.poll();

    expect(harness.sent).toEqual([]);
  });

  it("pauses live output after the per-command limit", async () => {
    const harness = createStreamHarness(8);
    harness.setCommands([{ taskId: "t1", toolUseId: "toolu_1" }]);
    harness.setOutput("t1", "0123456789\n");
    await harness.stream.poll();
    harness.setOutput("t1", "0123456789\nmore\n");
    await harness.stream.poll();

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]).toMatchObject({
      kind: "item.outputDelta",
      text: "0123456789\n\n[Live output paused. The full result appears when the command finishes.]\n",
    });
  });

  it("starts a command over when its task id comes back after it ended", async () => {
    const harness = createStreamHarness();
    harness.setCommands([{ taskId: "t1", toolUseId: "toolu_1" }]);
    harness.setOutput("t1", "first\n");
    await harness.stream.poll();
    harness.setCommands([]);
    await harness.stream.poll();
    harness.setCommands([{ taskId: "t1", toolUseId: "toolu_2" }]);
    harness.setOutput("t1", "again\n");
    await harness.stream.poll();

    expect(harness.sent.map((delta) => "text" in delta && delta.text)).toEqual([
      "first\n",
      "again\n",
    ]);
  });
});
