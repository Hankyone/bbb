import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { DISABLED_PLUGIN_IDS } from "./isolated-database.mjs";

const execFileAsync = promisify(execFile);
const START_TIMEOUT_MS = 60_000;
const QUIET_WINDOW_MS = 12_000;
const QUIET_TIMEOUT_MS = 600_000;
const QUIET_BYTES = 64 * 1024;
const STOP_TIMEOUT_MS = 20_000;
const LIVE_PORTS = new Set([9229, 38886, 38887, 38888, 38889]);

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return LIVE_PORTS.has(port) ? freePort() : port;
}

export function isolatedEnvironment({ homeDir, dataDir, port, daemonPort }) {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const temporary = join(homeDir, "tmp");
  const roaming = join(homeDir, "AppData", "Roaming");
  const local = join(homeDir, "AppData", "Local");
  for (const directory of [temporary, roaming, local]) {
    mkdirSync(directory, { recursive: true });
  }
  return {
    APPDATA: roaming,
    BB_BENCH_ALLOWED_PORT: String(port),
    BB_DATA_DIR: dataDir,
    BB_HOST_DAEMON_PORT: String(daemonPort),
    BB_MARKETPLACE_URL: "http://127.0.0.1:9/marketplace.json",
    BB_SERVER_BIND_HOST: "127.0.0.1",
    BB_SERVER_PORT: String(port),
    BB_TELEMETRY: "false",
    BB_TELEMETRY_URL: "http://127.0.0.1:9/telemetry",
    HOME: homeDir,
    LOCALAPPDATA: local,
    NODE_ENV: "production",
    NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "server-guard.mjs")).href}`,
    PATH: [
      dirname(process.execPath),
      join(systemRoot, "System32"),
      systemRoot,
    ].join(process.platform === "win32" ? ";" : ":"),
    SystemRoot: systemRoot,
    TEMP: temporary,
    TMP: temporary,
    USERPROFILE: homeDir,
  };
}

export async function writtenByProcesses(pids) {
  if (process.platform !== "win32" || pids.length === 0) return null;
  const { stdout } = await execFileAsync("powershell.exe", [
    "-NoProfile",
    "-Command",
    `(Get-CimInstance Win32_Process -Filter '${pids.map((pid) => `ProcessId=${pid}`).join(" or ")}' | Measure-Object WriteTransferCount -Sum).Sum`,
  ]);
  return Number(stdout.trim());
}

async function processCounters(pid) {
  if (process.platform !== "win32") return null;
  const { stdout } = await execFileAsync("powershell.exe", [
    "-NoProfile",
    "-Command",
    `$c = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; $p = Get-Process -Id ${pid}; "$($p.PrivateMemorySize64) $($p.WorkingSet64) $($c.WriteTransferCount)"`,
  ]);
  const [privateBytes, workingSet, writtenBytes] = stdout
    .trim()
    .split(" ")
    .map(Number);
  return { at: performance.now(), privateBytes, workingSet, writtenBytes };
}

export async function waitForQuietDisk(
  counters,
  { windowMs = QUIET_WINDOW_MS, timeoutMs = QUIET_TIMEOUT_MS } = {},
) {
  const deadline = performance.now() + timeoutMs;
  let before = await counters();
  while (before !== null && performance.now() < deadline) {
    await delay(windowMs);
    const after = await counters();
    if (after.writtenBytes - before.writtenBytes < QUIET_BYTES) return true;
    before = after;
  }
  return before === null;
}

export async function startIsolatedServer({
  checkout,
  dataDir,
  homeDir,
  logPath,
  allowedPluginIds = [],
}) {
  const entry = join(checkout, "packages/bb-app/server/dist/index.js");
  if (!existsSync(entry)) {
    throw new Error(
      `${entry} is missing. Build it first: pnpm exec turbo run build --filter=bb-app`,
    );
  }
  const port = await freePort();
  const daemonPort = await freePort();
  const log = createWriteStream(logPath, { flags: "a" });
  const spawnedAt = performance.now();
  const child = spawn(
    process.execPath,
    ["--use-system-ca", "--use-env-proxy", entry],
    {
      cwd: homeDir,
      env: isolatedEnvironment({ homeDir, dataDir, port, daemonPort }),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    },
  );
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let exited = null;
  child.once("exit", (code, signal) => {
    exited = `exit ${code ?? signal}`;
  });
  const url = `http://127.0.0.1:${port}`;

  let nextId = 0;
  const waiting = new Map();
  child.on("message", (message) => {
    waiting.get(message?.bbBench)?.(message.value);
    waiting.delete(message?.bbBench);
  });
  const snapshot = ({ gc = false } = {}) =>
    new Promise((resolve, reject) => {
      if (exited !== null) {
        reject(new Error(`the benchmark server stopped: ${exited}`));
        return;
      }
      nextId += 1;
      waiting.set(nextId, resolve);
      child.send({ bbBench: "snapshot", id: nextId, gc });
    });

  const waitFor = async (check, label) => {
    const deadline = performance.now() + START_TIMEOUT_MS;
    while (performance.now() < deadline) {
      if (exited !== null) throw new Error(`server stopped: ${exited}`);
      if (await check().catch(() => false))
        return performance.now() - spawnedAt;
      await delay(20);
    }
    throw new Error(`the server did not become ${label}; see ${logPath}`);
  };

  const stop = async () => {
    if (exited === null) {
      child.kill();
      const deadline = performance.now() + STOP_TIMEOUT_MS;
      while (exited === null && performance.now() < deadline) await delay(50);
    }
    log.end();
    if (exited === null) {
      throw new Error(`benchmark server ${child.pid} is still running`);
    }
  };

  try {
    const healthyMs = await waitFor(async () => {
      const response = await fetch(`${url}/health`);
      return response.ok;
    }, "healthy");
    let plugins = [];
    const pluginsMs = await waitFor(async () => {
      const response = await fetch(`${url}/api/v1/plugins`);
      const body = await response.json();
      plugins = Array.isArray(body) ? body : body.plugins;
      return (
        response.ok &&
        plugins.some((plugin) => plugin.status === "running") &&
        plugins.every(
          (plugin) => !["loading", "starting"].includes(plugin.status),
        )
      );
    }, "ready with its plugins");
    const running = plugins
      .filter((plugin) => plugin.status === "running")
      .map((plugin) => plugin.id)
      .sort();
    const unsafe = running.filter(
      (id) =>
        DISABLED_PLUGIN_IDS.includes(id) && !allowedPluginIds.includes(id),
    );
    if (unsafe.length > 0) {
      throw new Error(`refusing to measure: ${unsafe.join(", ")} started`);
    }
    return {
      url,
      pid: child.pid,
      healthyMs,
      pluginsMs,
      running,
      snapshot,
      counters: () => processCounters(child.pid),
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
