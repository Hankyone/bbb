import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { DesiredListener } from "./contract.ts";
import { createSupervisor, type Supervisor } from "./supervisor.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(read: () => T | null | undefined | false, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await sleep(50);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "always-on-test-"));
  const signals: string[] = [];
  const supervisor = createSupervisor({
    dataDir,
    platform: process.platform,
    nodePath: process.execPath,
    env: () => ({ ...process.env }),
    onEvent: (threadId) => signals.push(threadId),
    readIdentity: async () => null,
  });
  return { dataDir, signals, supervisor };
}

function listener(threadId: string, content: string, revision = 1): DesiredListener {
  return { threadId, revision, source: { kind: "copy", name: "listen.mjs", content }, interpreter: null, args: [], cwd: null };
}

async function stop(supervisor: Supervisor, dataDir: string) {
  await supervisor.stopAll();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

const LONG_RUNNING = `
console.log("first event");
console.log(JSON.stringify({ id: "a1", text: "second event" }));
console.error("diagnostic line");
process.stdout.write("\\n");
setInterval(() => {}, 1000);
`;

test("stdout lines become events that stay in the outbox until acknowledged", async () => {
  const { dataDir, signals, supervisor } = setup();
  try {
    const desired = [listener("thr_one", LONG_RUNNING)];
    supervisor.sync(desired, {});
    const outbox = await waitFor(() => {
      const result = supervisor.sync(desired, {});
      return result.outboxes.thr_one.items.length === 2 && result.outboxes.thr_one;
    });
    assert.deepEqual(outbox.items.map((item) => [item.text, item.id]), [["first event", null], ["second event", "a1"]]);
    await waitFor(() => signals.includes("thr_one"));
    const status = await waitFor(() => {
      const current = supervisor.sync(desired, {}).listeners.thr_one;
      return current.stderrTail.length > 0 && current;
    });
    assert.equal(status.state, "running");
    assert.deepEqual(status.stderrTail, ["diagnostic line"]);

    const afterFirstAck = supervisor.sync(desired, { thr_one: { epoch: outbox.epoch, seq: outbox.items[0].seq } });
    assert.deepEqual(afterFirstAck.outboxes.thr_one.items.map((item) => item.text), ["second event"]);
    const ignoredAck = supervisor.sync(desired, { thr_one: { epoch: "another-epoch", seq: 99 } });
    assert.equal(ignoredAck.outboxes.thr_one.items.length, 1);
  } finally {
    await stop(supervisor, dataDir);
  }
});

test("unacknowledged events survive a new supervisor, as after a daemon restart", async () => {
  const first = setup();
  const desired = [listener("thr_two", LONG_RUNNING)];
  first.supervisor.sync(desired, {});
  const before = await waitFor(() => {
    const result = first.supervisor.sync(desired, {});
    return result.outboxes.thr_two.items.length === 2 && result.outboxes.thr_two;
  });
  await first.supervisor.stopAll();
  const second = createSupervisor({
    dataDir: first.dataDir,
    platform: process.platform,
    nodePath: process.execPath,
    env: () => ({ ...process.env }),
    onEvent: () => undefined,
    readIdentity: async () => null,
  });
  try {
    const after = second.sync([], {});
    assert.deepEqual(after.outboxes, {});
    const resumed = second.sync([{ ...desired[0], source: { kind: "copy", name: "listen.mjs", content: "setInterval(() => {}, 1000);" } }], {});
    assert.equal(resumed.outboxes.thr_two.epoch, before.epoch);
    assert.deepEqual(resumed.outboxes.thr_two.items.map((item) => item.seq), before.items.map((item) => item.seq));
  } finally {
    await stop(second, first.dataDir);
  }
});

test("a crashing script is restarted with its stderr and exit recorded", async () => {
  const { dataDir, supervisor } = setup();
  try {
    const desired = [listener("thr_crash", `console.error("boom"); process.exit(3);`)];
    supervisor.sync(desired, {});
    const status = await waitFor(() => {
      const current = supervisor.sync(desired, {}).listeners.thr_crash;
      return current.restarts >= 2 && current;
    }, 10_000);
    assert.equal(status.lastExit?.code, 3);
    assert.ok(status.stderrTail.includes("boom"));
    assert.ok(status.state === "restarting" || status.state === "crashing" || status.state === "running");
  } finally {
    await stop(supervisor, dataDir);
  }
});

test("a new revision replaces the running script, and removal stops it", async () => {
  const { dataDir, supervisor } = setup();
  try {
    const v1 = [listener("thr_rev", `console.log("v1"); setInterval(() => {}, 1000);`, 1)];
    supervisor.sync(v1, {});
    const firstPid = await waitFor(() => supervisor.sync(v1, {}).listeners.thr_rev.pid);
    await waitFor(() => supervisor.sync(v1, {}).outboxes.thr_rev?.items.some((item) => item.text === "v1"));
    const v2 = [listener("thr_rev", `console.log("v2"); setInterval(() => {}, 1000);`, 2)];
    supervisor.sync(v2, {});
    const secondPid = await waitFor(() => {
      const pid = supervisor.sync(v2, {}).listeners.thr_rev.pid;
      return pid !== null && pid !== firstPid && pid;
    });
    await waitFor(() => !alive(firstPid));
    const texts = await waitFor(() => {
      const items = supervisor.sync(v2, {}).outboxes.thr_rev.items.map((item) => item.text);
      return items.includes("v2") && items;
    });
    assert.deepEqual(texts, ["v1", "v2"]);
    assert.equal(fs.readFileSync(path.join(dataDir, "listeners", "thr_rev", "listen.mjs"), "utf8").includes("v2"), true);

    supervisor.sync([], {});
    await waitFor(() => !alive(secondPid));
    assert.equal(supervisor.size(), 0);
  } finally {
    await stop(supervisor, dataDir);
  }
});

test("the script gets a state folder that persists across restarts", async () => {
  const { dataDir, supervisor } = setup();
  try {
    const script = `
      import fs from "node:fs";
      import path from "node:path";
      const file = path.join(process.env.ALWAYS_ON_STATE_DIR, "runs.txt");
      const runs = (fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) : 0) + 1;
      fs.writeFileSync(file, String(runs));
      console.log("run " + runs + " " + process.env.ALWAYS_ON_THREAD_ID);
      if (runs < 2) process.exit(0);
      setInterval(() => {}, 1000);
    `;
    const desired = [listener("thr_state", script)];
    supervisor.sync(desired, {});
    const texts = await waitFor(() => {
      const items = supervisor.sync(desired, {}).outboxes.thr_state.items.map((item) => item.text);
      return items.length === 2 && items;
    });
    assert.deepEqual(texts, ["run 1 thr_state", "run 2 thr_state"]);
  } finally {
    await stop(supervisor, dataDir);
  }
});
