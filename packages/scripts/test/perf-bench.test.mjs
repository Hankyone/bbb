import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { createMigratedConnection } from "@bb/db/testing";
import { expect, it, onTestFinished } from "vitest";
import {
  abandonEarlierDocuments,
  normalizeRequest,
} from "../../../scripts/perf/app-traffic.mjs";
import { waitForQuietDisk } from "../../../scripts/perf/isolated-server.mjs";
import {
  markArchivedThreadsCompacted,
  pickSweepThreads,
  pickThreadsBySize,
  scrubDatabase,
} from "../../../scripts/perf/isolated-database.mjs";
import { summarizeServerLog } from "../../../scripts/perf/live-log.mjs";
import {
  chanceOfNoOverlap,
  compareMetrics,
  summarizeRuns,
} from "../../../scripts/perf/report.mjs";

const execute = promisify(execFile);
const guard = new URL(
  "../../../scripts/perf/server-guard.mjs",
  import.meta.url,
);

it("strips sign-ins, queued sends and outward-facing plugins from the copy", () => {
  const db = createMigratedConnection().$client;
  onTestFinished(() => db.close());
  const addPlugin = db.prepare(
    `insert into plugins (id, source, root_dir, version, enabled, installed_at, updated_at)
     values (?, ?, ?, '1.0.0', 1, 1, 1)`,
  );
  for (const id of ["account-pool", "thread-list"]) {
    addPlugin.run(id, `path:${id}`, `/plugins/${id}`);
    db.prepare(
      "insert into plugin_kv (plugin_id, key, value, updated_at) values (?, 'token', '\"x\"', 1)",
    ).run(id);
  }
  db.prepare(
    `insert into user_plugin_choices (plugin_id, removed_at, enabled, updated_at)
     values ('account-pool', null, 1, 1)`,
  ).run();
  db.prepare(
    "insert into plugin_schedules (plugin_id, name, cron, next_run_at, updated_at) values ('thread-list', 'x', '* * * * *', 1, 1)",
  ).run();

  scrubDatabase(db, 5);

  expect(
    db.prepare("select id, enabled from plugins order by id").all(),
  ).toEqual([
    { id: "account-pool", enabled: 0 },
    { id: "thread-list", enabled: 1 },
  ]);
  expect(
    db
      .prepare(
        "select enabled from user_plugin_choices where plugin_id = 'account-pool'",
      )
      .get(),
  ).toEqual({ enabled: 0 });
  expect(db.prepare("select plugin_id from plugin_kv").all()).toEqual([
    { plugin_id: "thread-list" },
  ]);
  expect(db.prepare("select * from plugin_schedules").all()).toEqual([]);
  expect(
    db
      .prepare(
        "select key, value from app_settings_values where key = 'localNetworkEnabled'",
      )
      .get(),
  ).toEqual({ key: "localNetworkEnabled", value: "false" });
});

it("leaves no archived thread waiting for compression", () => {
  const db = createMigratedConnection().$client;
  onTestFinished(() => db.close());
  db.exec(`
    pragma foreign_keys = off;
    drop table if exists thread_compactions;
    drop table threads;
    create table threads (id text primary key, archived_at integer);
    insert into threads values ('open', null), ('old', 5), ('done', 5);
  `);
  expect(markArchivedThreadsCompacted(db, 9)).toBeNull();
  db.exec(`
    create table thread_compactions (thread_id text primary key, compacted_at integer);
    insert into thread_compactions values ('done', 7);
  `);
  expect(markArchivedThreadsCompacted(db, 9)).toBe(1);
  expect(
    db.prepare("select * from thread_compactions order by thread_id").all(),
  ).toEqual([
    { thread_id: "done", compacted_at: 9 },
    { thread_id: "old", compacted_at: 9 },
  ]);
});

it("lets the guarded server reach only its own port", async () => {
  const other = createServer((_request, response) => response.end("reached"));
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise((resolve) => other.close(resolve)));
  const { port } = other.address();
  const probe = `
    const results = [];
    for (const url of [${JSON.stringify(`http://127.0.0.1:${port}/`)}, "https://example.com/"]) {
      results.push(await fetch(url).then((r) => r.text(), (e) => e.cause.code));
    }
    try { (await import("node:http")).createServer().listen(0, "0.0.0.0"); results.push("listening"); }
    catch { results.push("refused"); }
    process.stdout.write(JSON.stringify(results));
    process.exit(0);`;
  const run = async (allowedPort) => {
    const { stdout } = await execute(
      process.execPath,
      [`--import=${guard.href}`, "--input-type=module", "--eval", probe],
      {
        env: { ...process.env, BB_BENCH_ALLOWED_PORT: String(allowedPort) },
        windowsHide: true,
      },
    );
    return JSON.parse(stdout);
  };
  await expect(run(port)).resolves.toEqual([
    "reached",
    "ECONNREFUSED",
    "refused",
  ]);
  await expect(run(1)).resolves.toEqual([
    "ECONNREFUSED",
    "ECONNREFUSED",
    "refused",
  ]);
});

it("waits for the server's one-time cleanup before saving the starting state", async () => {
  const written = [0, 90_000, 133_000_000, 133_000_100, 133_000_200];
  let reads = 0;
  const counters = async () => ({ writtenBytes: written[reads++] });
  await expect(
    waitForQuietDisk(counters, { windowMs: 1, timeoutMs: 1_000 }),
  ).resolves.toBe(true);
  expect(reads).toBe(4);
  let busy = 0;
  await expect(
    waitForQuietDisk(async () => ({ writtenBytes: (busy += 1_000_000) }), {
      windowMs: 1,
      timeoutMs: 20,
    }),
  ).resolves.toBe(false);
});

it("summarizes a real server log by day without needing a run", () => {
  const time = new Date(2026, 11, 22, 12).getTime();
  const load = (ms, bytes) =>
    `bb connect thread load path=/x status=200 originTtfbMs=${ms} originBodyMs=0.1 totalMs=${ms} responseBytes=${bytes} contentEncoding=br`;
  const lines = [
    { time, msg: load(4, 100) },
    { time, msg: `[plugin:connect] ${load(8, 300)}` },
    { time, msg: load(6, 200) },
    { time, msg: "Slow DB query", durationMs: 120 },
    { time, msg: "Event loop stalled", maxDelayMs: 900 },
    { time, msg: "Thread archived" },
  ].map((entry) => JSON.stringify(entry));
  expect(summarizeServerLog([...lines, "not json", ""])).toEqual([
    {
      date: "2026-12-22",
      threadLoads: 3,
      threadLoadMedianMs: 6,
      threadLoadP95Ms: 8,
      threadLoadMedianBytes: 200,
      longestStallMs: 900,
      slowQueries: 1,
      stalls: 1,
      slowCheckpoints: 0,
      lostDaemons: 0,
      serverStarts: 0,
    },
  ]);
});

it("picks the same threads for the same database", () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: `thr_${String(index).padStart(3, "0")}`,
    events: index * 10,
  }));
  const shuffled = [...rows].reverse();
  expect(pickThreadsBySize(shuffled)).toEqual(pickThreadsBySize(rows));
  expect(pickThreadsBySize(rows).veryLarge.events).toBe(1_000);
  expect(pickSweepThreads(shuffled, 4).map((row) => row.events)).toEqual([
    120, 370, 630, 880,
  ]);
});

it("stops waiting for requests that belonged to the page before a navigation", () => {
  const inFlight = new Map([
    ["old", { document: "first" }],
    ["new", { document: "second" }],
  ]);
  abandonEarlierDocuments(inFlight, "second", (id) => inFlight.delete(id));
  expect([...inFlight.keys()]).toEqual(["new"]);
});

it("groups requests that differ only in ids, hashes and values", () => {
  expect(
    normalizeRequest(
      "GET",
      "http://127.0.0.1:1/api/v1/threads/thr_abcdefgh12/timeline?deferContent=true&afterTag=q1",
    ),
  ).toBe("GET /api/v1/threads/:id/timeline?afterTag&deferContent=true");
  expect(
    normalizeRequest("GET", "http://127.0.0.1:1/assets/index-Ab_9xY12.js"),
  ).toBe("GET /assets/index-:hash.js");
});

it("calls a change real only when the repeated runs do not overlap", () => {
  const metric = (min, median, max) => ({
    unit: "ms",
    min,
    median,
    max,
    samples: 3,
  });
  const before = {
    faster: metric(90, 100, 110),
    noisy: metric(90, 100, 110),
    slower: metric(90, 100, 110),
  };
  const after = {
    faster: metric(40, 50, 60),
    noisy: metric(60, 80, 95),
    slower: metric(120, 130, 140),
  };
  expect(
    compareMetrics(before, after).map((row) => [row.name, row.verdict]),
  ).toEqual([
    ["faster", "better"],
    ["noisy", "same"],
    ["slower", "worse"],
  ]);
  expect(summarizeRuns([])).toEqual({});
  expect(chanceOfNoOverlap(3, 3)).toBeCloseTo(0.1);
  expect(chanceOfNoOverlap(6, 3)).toBeCloseTo(2 / 84);
});
