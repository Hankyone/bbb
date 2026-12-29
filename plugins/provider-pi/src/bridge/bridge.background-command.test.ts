import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  FULL_PERMISSION_OPTIONS,
  type FakePiBridgeHarness,
  startFakePiBridge,
} from "./test-support.js";

const THREAD_ID = "thr_background";

let harness: FakePiBridgeHarness;

const FAKE_BB_CLI = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const end = args.indexOf("--");
const own = end === -1 ? args : args.slice(0, end);
if (args[1] === "create") {
  const [program, programArgs] = end === -1
    ? ["/bin/bash", ["-c", own[own.indexOf("--command") + 1]]]
    : [args[end + 1], args.slice(end + 2)];
  spawn(program, programArgs, { detached: true, stdio: "ignore", windowsHide: true }).unref();
}
process.stdout.write(own.includes("--json")
  ? JSON.stringify({ id: "term_fake", status: "running" })
  : "Created terminal term_fake");
`;

beforeEach(async () => {
  harness = await startFakePiBridge({
    prefix: "bb-pi-background-command-",
    initialize: true,
  });
  const cli = join(harness.workspaceDir, "bb");
  writeFileSync(cli, FAKE_BB_CLI);
  chmodSync(cli, 0o755);
  vi.stubEnv("BB_CLI", cli);
  vi.stubEnv("BB_THREAD_ID", THREAD_ID);
  vi.stubEnv("BB_THREAD_STORAGE", harness.workspaceDir);
  if (process.platform === "win32") {
    vi.stubEnv(
      "FAKE_PI_BASH",
      join(
        process.env.ProgramFiles ?? "C:\\Program Files",
        "Git",
        "bin",
        "bash.exe",
      ),
    );
  }
}, 90_000);

afterEach(async () => {
  await harness.teardown();
}, 90_000);

function taskStatuses(): unknown[] {
  return harness.deltasOf(THREAD_ID).flatMap((delta) => {
    const item = delta.item as
      | { type?: unknown; taskStatus?: unknown }
      | undefined;
    return item?.type === "backgroundTask"
      ? [[delta.kind, item.taskStatus]]
      : [];
  });
}

it("starts a turn with the result when a background command finishes after Pi went idle", async () => {
  const started = await harness.startThread(THREAD_ID);
  const { providerThreadId } = started.result as { providerThreadId: string };
  const response = await harness.request(1, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId,
    clientRequestId: "creq_bg23456789",
    input: [
      {
        type: "text",
        text: `/tool bash ${JSON.stringify({ command: "sleep 2; echo built", timeout: 0 })}`,
        mentions: [],
      },
    ],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(response.error).toBeUndefined();
  const idleAt = await harness.waitForTurnBoundary(THREAD_ID);
  await harness.waitFor(
    () => taskStatuses().length > 0,
    "the background task to appear",
  );
  expect(taskStatuses()).toEqual([["item.open", "running"]]);

  await harness.waitForTurnBoundary(THREAD_ID, idleAt);
  expect(taskStatuses()).toEqual([
    ["item.open", "running"],
    ["item.close", "completed"],
  ]);
  const woken = harness.deltasOf(THREAD_ID).slice(idleAt);
  expect(woken.map((delta) => delta.kind)).toContain("turn.open");
  expect(JSON.stringify(woken)).toContain("finished with exit code 0");
  expect(JSON.stringify(woken)).toContain("built");
}, 90_000);
