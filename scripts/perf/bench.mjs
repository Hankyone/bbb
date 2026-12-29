#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { driveApp, launchBrowser, watchStreamedText } from "./app-traffic.mjs";
import {
  markArchivedThreadsCompacted,
  readDatabaseSize,
} from "./isolated-database.mjs";
import { startIsolatedServer, waitForQuietDisk } from "./isolated-server.mjs";
import {
  readServerLogs,
  renderHistory,
  summarizeServerLog,
} from "./live-log.mjs";
import { connectSimulatedDaemon } from "./live-turn.mjs";
import { replayRequests, sweepThreads } from "./replay.mjs";
import { renderComparison, renderSummary, summarizeRuns } from "./report.mjs";
import {
  buildPrivatePlugins,
  openWorkspace,
  restoreBase,
} from "./workspace.mjs";

const REPOSITORY = resolve(import.meta.dirname, "../..");
const SETTLE_AFTER_START_MS = 5_000;
const IDLE_MS = 20_000;
const APP_IDLE_MS = 15_000;
const REPLAY_ROUNDS = 10;

const HELP = `Measure a production build of the bb server and app on a private copy of a database.

  node scripts/perf/bench.mjs run --golden <dir with bb.db> --out <result.json>
  node scripts/perf/bench.mjs compare <before.json> <after.json> [--all]
  node scripts/perf/bench.mjs show <result.json>
  node scripts/perf/bench.mjs history <server log dir>
                     What a real server's logs say per day: remote thread load
                     times, slow queries, stalls. Reads only; starts nothing.

Options for run:
  --checkout <dir>   Checkout to measure (default: this one). Build it first:
                     pnpm exec turbo run build --filter=bb-app
  --runs <n>         Repeated runs, used to show noise (default 3)
  --prepared <dir>   Where the scrubbed working copy is kept between runs
                     (default: golden-work next to the golden directory). It is
                     one database file; each run starts from the same bytes
                     because only the pages the last run changed are put back.
  --lock <command>   Command prefix that waits for a quiet machine. It is taken once
                     for all measured runs, back to back (about 100 seconds each,
                     with a few seconds between them to put the database back).
                     Copying and preparing happen outside it.
  --work <dir>       Folder for the temporary server (default: the system temp folder)
  --keep             Keep the temporary server folder and its log

The first start upgrades the database and is reported on its own. Threads that
were already archived are then marked as compacted, so the one-time compression
of old threads does not run while anything is measured. Sizes are before it.

The server runs with an empty home folder and no sign-ins, plugins that act on
the outside world are off, and it can only open connections to itself.`;

const read = (path) => JSON.parse(readFileSync(path, "utf8"));

const log = (message) => process.stderr.write(`[bench] ${message}\n`);

function readCommit(checkout) {
  const git = (...args) =>
    execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim();
  const dirty = git("status", "--porcelain", "--untracked-files=no") !== "";
  return `${git("rev-parse", "--short=10", "HEAD")}${dirty ? "+changes" : ""}`;
}

function warnAboutStaleBuild(checkout) {
  const builtAt = statSync(
    join(checkout, "packages/bb-app/server/dist/index.js"),
    { throwIfNoEntry: false },
  )?.mtimeMs;
  const committedAt =
    1_000 *
    Number(
      execFileSync("git", ["-C", checkout, "log", "-1", "--format=%ct"], {
        encoding: "utf8",
      }),
    );
  if (builtAt !== undefined && builtAt < committedAt) {
    log("Warning: the build is older than the checked-out commit; rebuild it");
  }
}

function measureBundle(checkout) {
  const dist = join(checkout, "packages/bb-app/app/dist");
  const stats = JSON.parse(
    readFileSync(join(checkout, "apps/app/bundle-stats.json"), "utf8"),
  );
  const brotliSize = (file, fallback) =>
    existsSync(`${file}.br`) ? statSync(`${file}.br`).size : fallback;
  const sum = (files) =>
    files.reduce(
      (total, file) => {
        const bytes = statSync(file).size;
        return {
          raw: total.raw + bytes,
          brotli: total.brotli + brotliSize(file, bytes),
        };
      },
      { raw: 0, brotli: 0 },
    );
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const styles = [...html.matchAll(/href="\/?([^"]+\.css)"/gu)].map((match) =>
    join(dist, match[1]),
  );
  const scripts = sum(
    stats.bootChunks.map((chunk) => join(dist, chunk.fileName)),
  );
  const css = sum(styles);
  return {
    bootJsBytes: scripts.raw,
    bootJsBrotliBytes: scripts.brotli,
    bootJsFiles: stats.bootChunks.length,
    cssBytes: css.raw,
    cssBrotliBytes: css.brotli,
  };
}

const fileBytes = (path) =>
  statSync(path, { throwIfNoEntry: false })?.size ?? 0;

function writtenBetween(counters) {
  const { beforeIdle, afterIdle, beforeLiveTurn, afterLiveTurn } = counters;
  if (beforeIdle === null) return null;
  const between = (from, to) => to.writtenBytes - from.writtenBytes;
  return {
    startup: beforeIdle.writtenBytes,
    idlePerMinute:
      (between(beforeIdle, afterIdle) * 60_000) /
      (afterIdle.at - beforeIdle.at),
    appWorkload: between(afterIdle, beforeLiveTurn),
    liveTurn: between(beforeLiveTurn, afterLiveTurn),
    threadSweep: between(afterLiveTurn, counters.afterWorkload),
  };
}

async function measureMemory(server) {
  const counters = await server.counters();
  const { heapUsed: liveHeap } = await server.snapshot({ gc: true });
  return { ...(counters ?? {}), liveHeap };
}

async function measureRun({ checkout, dataDir, homeDir, logPath, meta }) {
  const browser = await launchBrowser(checkout);
  try {
    return await measureServer({
      browser,
      checkout,
      dataDir,
      homeDir,
      logPath,
      meta,
    });
  } finally {
    await browser.close();
  }
}

async function measureServer({
  browser,
  checkout,
  dataDir,
  homeDir,
  logPath,
  meta,
}) {
  const server = await startIsolatedServer({
    checkout,
    dataDir,
    homeDir,
    logPath,
  });
  try {
    const started = await server.snapshot();
    await delay(SETTLE_AFTER_START_MS);
    const beforeIdle = await server.counters();
    const settled = await server.snapshot();
    await delay(IDLE_MS);
    const idle = await server.snapshot();
    const afterStartup = await measureMemory(server);
    const beforeWorkload = await server.snapshot();
    const connectDaemon = (stream) =>
      connectSimulatedDaemon({ checkout, server, dataDir, stream });
    const app = await driveApp({
      browser,
      server,
      threads: meta.threads,
      idleMs: APP_IDLE_MS,
      streamThreadId: meta.stream.threadId,
      connectDaemon: () => connectDaemon(meta.stream),
    });
    const afterApp = await server.snapshot();
    const { replay: requests, counters, ...appResult } = app;
    const replay = await replayRequests({
      server,
      replay: requests,
      rounds: REPLAY_ROUNDS,
    });
    const sweep = await sweepThreads({ server, threads: meta.sweepThreads });
    const afterWorkload = await measureMemory(server);
    const databaseBytes = fileBytes(join(dataDir, "bb.db"));
    const walBytes = fileBytes(join(dataDir, "bb.db-wal"));
    const streamedText = await watchStreamedText({
      browser,
      server,
      threadId: meta.listedStream.threadId,
      connectDaemon: () => connectDaemon(meta.listedStream),
    });
    const final = await server.snapshot();
    return {
      startup: {
        healthyMs: server.healthyMs,
        pluginsMs: server.pluginsMs,
        cpuMs: started.cpuMs,
      },
      databaseBytes,
      walBytes,
      streamedText,
      writtenBytes: writtenBetween({
        beforeIdle,
        afterIdle: afterStartup,
        ...counters,
        afterWorkload,
      }),
      memory: { afterStartup, afterWorkload },
      idleCpuMsPerMinute:
        ((idle.cpuMs - settled.cpuMs) * 60_000) / (idle.at - settled.at),
      workloadCpuMs: afterApp.cpuMs - beforeWorkload.cpuMs,
      app: appResult,
      replay,
      sweep,
      bundle: measureBundle(checkout),
      plugins: server.running,
      blockedConnections: final.blocked,
    };
  } finally {
    await server.stop();
  }
}

async function runSelf({ prefix = [], command, requestPath, request }) {
  writeFileSync(requestPath, JSON.stringify(request));
  const [program, ...args] = [
    ...prefix,
    process.execPath,
    fileURLToPath(import.meta.url),
    command,
    requestPath,
  ];
  const child = spawn(program, args, {
    stdio: ["ignore", "ignore", "inherit"],
    windowsHide: true,
  });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (code !== 0) throw new Error(`${command} failed with exit ${code}`);
}

async function measureBackToBack({ golden, root, resultPaths, ...request }) {
  for (const [index, resultPath] of resultPaths.entries()) {
    const startedAt = Date.now();
    const restoredBytes = await restoreBase({ golden, root });
    log(
      `Run ${index + 1} of ${resultPaths.length}: put back ${Math.round(restoredBytes / 1024 / 1024)} MB in ${((Date.now() - startedAt) / 1_000).toFixed(1)} s`,
    );
    await runSelf({
      command: "measure-run",
      requestPath: `${resultPath}.request`,
      request: { ...request, resultPath },
    });
  }
}

const removeDirectory = (path) =>
  rm(path, { recursive: true, force: true, maxRetries: 10 });

async function run(options) {
  if (options.golden === undefined || options.out === undefined) {
    throw new Error("run needs --golden and --out");
  }
  const checkout = resolve(options.checkout ?? REPOSITORY);
  const golden = resolve(options.golden);
  const prepared = resolve(
    options.prepared ?? join(dirname(golden), "golden-work"),
  );
  const runs = Number(options.runs ?? 3);
  if (!Number.isInteger(runs) || runs < 1)
    throw new Error("--runs must be 1 or more");
  const commit = readCommit(checkout);
  warnAboutStaleBuild(checkout);
  const workRoot = resolve(options.work ?? tmpdir());
  const work = join(workRoot, `bb-bench-${process.pid}`);
  const homeDir = join(work, "home");
  const logPath = join(work, "server.log");
  const workspace = await openWorkspace({
    checkout,
    golden,
    root: prepared,
    log,
  });
  const { dataDir, meta } = workspace;
  try {
    await mkdir(homeDir, { recursive: true });
    const toolchain = `${prepared}-toolchain`;
    buildPrivatePlugins(checkout, toolchain);
    log(`Resetting the working copy for ${commit}`);
    await workspace.startFromPrepared(toolchain);
    const start = () =>
      startIsolatedServer({ checkout, dataDir, homeDir, logPath });
    log("First start: runs migrations and fills the plugin cache");
    const sizeBefore = workspace.editDatabase(readDatabaseSize);
    const first = await start();
    const upgraded = await first.counters();
    const { cpuMs } = await first.snapshot();
    await first.stop();
    const alreadyCompacted = workspace.editDatabase((db) =>
      markArchivedThreadsCompacted(db, Date.now()),
    );
    const sizeAfter = workspace.editDatabase(readDatabaseSize);
    log("Second start: finishes the startup cleanup");
    const second = await start();
    await delay(SETTLE_AFTER_START_MS);
    if (!(await waitForQuietDisk(second.counters))) {
      log("Warning: the server is still rewriting the database");
    }
    const cleaned = await second.counters();
    await second.stop();
    const firstStart = {
      healthyMs: first.healthyMs,
      pluginsMs: first.pluginsMs,
      cpuMs,
      writtenBytes: upgraded?.writtenBytes ?? null,
      sizeBefore,
      sizeAfter,
      alreadyCompacted,
      cleanupWrittenBytes: cleaned?.writtenBytes ?? null,
      sizeAfterCleanup: workspace.editDatabase(readDatabaseSize),
    };
    log(`First start: ${JSON.stringify(firstStart)}`);
    await workspace.captureBase();
    const resultPaths = Array.from({ length: runs }, (_, index) =>
      join(work, `result-${index + 1}.json`),
    );
    await runSelf({
      prefix: options.lock?.split(/\s+/u).filter(Boolean),
      command: "measure",
      requestPath: join(work, "request.json"),
      request: {
        checkout,
        golden,
        root: prepared,
        dataDir,
        homeDir,
        logPath,
        meta,
        resultPaths,
      },
    });
    const results = resultPaths.map(read);
    const result = {
      version: 1,
      commit,
      measuredAt: new Date().toISOString(),
      node: process.version,
      threadEvents: Object.fromEntries(
        Object.entries(meta.threads).map(([size, thread]) => [
          size,
          thread.events,
        ]),
      ),
      firstStart,
      metrics: summarizeRuns(results),
      runs: results,
    };
    await mkdir(dirname(resolve(options.out)), { recursive: true });
    writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`);
    process.stdout.write(`${renderSummary(result)}\n`);
  } finally {
    workspace.release();
    if (options.keep !== true) {
      await removeDirectory(work);
    } else {
      log(`Kept ${work}: ${readdirSync(work).join(", ")}`);
    }
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    all: { type: "boolean" },
    checkout: { type: "string" },
    golden: { type: "string" },
    help: { type: "boolean", short: "h" },
    keep: { type: "boolean" },
    lock: { type: "string" },
    out: { type: "string" },
    prepared: { type: "string" },
    runs: { type: "string" },
    work: { type: "string" },
  },
});
const [command, ...paths] = positionals;
if (values.help || command === undefined) {
  process.stdout.write(`${HELP}\n`);
} else if (command === "run") {
  await run(values);
} else if (command === "measure" && paths.length === 1) {
  await measureBackToBack(read(paths[0]));
} else if (command === "measure-run" && paths.length === 1) {
  const { resultPath, ...request } = read(paths[0]);
  writeFileSync(resultPath, JSON.stringify(await measureRun(request)));
} else if (command === "compare" && paths.length === 2) {
  process.stdout.write(
    `${renderComparison(read(paths[0]), read(paths[1]), { all: values.all })}\n`,
  );
} else if (command === "history" && paths.length === 1) {
  process.stdout.write(
    `${renderHistory(summarizeServerLog(readServerLogs(paths[0])))}\n`,
  );
} else if (command === "show" && paths.length === 1) {
  process.stdout.write(`${renderSummary(read(paths[0]))}\n`);
} else {
  process.stderr.write(`${HELP}\n`);
  process.exitCode = 2;
}
