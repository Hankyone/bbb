import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PiBackgroundCommands } from "./background-commands.js";

const POLL_MS = 10;

let directory: string;
let deltas: ThreadDelta[];
let wake: ReturnType<
  typeof vi.fn<(threadId: string, text: string) => Promise<void>>
>;
let isTerminalOpen: ReturnType<
  typeof vi.fn<(threadId: string, terminalId: string) => Promise<boolean>>
>;
let commands: PiBackgroundCommands;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bb-pi-background-"));
  deltas = [];
  wake = vi.fn(async () => undefined);
  isTerminalOpen = vi.fn(async () => true);
  commands = new PiBackgroundCommands({
    emit: (_threadId, next) => deltas.push(...next),
    wake,
    isTerminalOpen,
    pollMs: POLL_MS,
    terminalCheckMs: POLL_MS,
  });
});

afterEach(async () => {
  commands.forgetThread("thr_1");
  await rm(directory, { recursive: true, force: true });
});

function watch(): void {
  commands.watch("thr_1", {
    toolCallId: "call-1",
    terminalId: "term_1",
    command: "pnpm test",
    outputPath: join(directory, "output.log"),
    exitPath: join(directory, "exit-code"),
  });
}

async function finish(exitCode: string, output: string): Promise<void> {
  await writeFile(join(directory, "output.log"), output);
  await writeFile(join(directory, "exit-code"), exitCode);
}

function taskStatuses(): unknown[] {
  return deltas.map((delta) =>
    "item" in delta && delta.item.type === "backgroundTask"
      ? [delta.kind, delta.item.taskStatus]
      : delta.kind,
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, POLL_MS * 8));

it("shows the command as background work and wakes Pi once with its result", async () => {
  watch();
  expect(taskStatuses()).toEqual([["item.open", "running"]]);
  await settle();
  expect(wake).not.toHaveBeenCalled();

  await finish("0\n", "all green\n");
  await vi.waitFor(() => expect(wake).toHaveBeenCalled());
  await settle();
  expect(wake).toHaveBeenCalledTimes(1);
  expect(wake.mock.calls[0]![0]).toBe("thr_1");
  expect(wake.mock.calls[0]![1]).toContain("exit code 0: pnpm test");
  expect(wake.mock.calls[0]![1]).toContain("all green");
  expect(taskStatuses()).toEqual([
    ["item.open", "running"],
    ["item.close", "completed"],
  ]);
});

it("reports a failing command as failed", async () => {
  watch();
  await finish("7\n", "boom\n");
  await vi.waitFor(() => expect(wake).toHaveBeenCalled());
  expect(wake.mock.calls[0]![1]).toContain("exit code 7");
  expect(taskStatuses().at(-1)).toEqual(["item.close", "failed"]);
});

it("retries the wake while Pi restarts, without closing the task twice", async () => {
  wake.mockRejectedValueOnce(new Error("Pi session is still starting"));
  watch();
  await finish("0\n", "done\n");
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
  await settle();
  expect(wake).toHaveBeenCalledTimes(2);
  expect(deltas).toHaveLength(2);
});

it("settles a closed terminal without waking Pi", async () => {
  watch();
  isTerminalOpen.mockResolvedValue(false);
  await vi.waitFor(() =>
    expect(taskStatuses().at(-1)).toEqual(["item.close", "stopped"]),
  );
  await settle();
  expect(wake).not.toHaveBeenCalled();
});

it("keeps waiting when the terminal's state cannot be read", async () => {
  isTerminalOpen.mockRejectedValue(new Error("server restarting"));
  watch();
  await vi.waitFor(() =>
    expect(isTerminalOpen.mock.calls.length).toBeGreaterThan(1),
  );
  expect(taskStatuses()).toEqual([["item.open", "running"]]);
});

it("does not wake a thread that was stopped", async () => {
  watch();
  commands.forgetThread("thr_1");
  await finish("0\n", "done\n");
  await settle();
  expect(wake).not.toHaveBeenCalled();
});

it("bounds the output it sends to Pi", async () => {
  watch();
  await finish("0\n", "x".repeat(100_000) + "END");
  await vi.waitFor(() => expect(wake).toHaveBeenCalled());
  const text = wake.mock.calls[0]![1];
  expect(text.length).toBeLessThan(9_000);
  expect(text).toContain("[Earlier output omitted]");
  expect(text).toContain("END");
});
