import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Ack, DesiredListener, HostSyncOutput, ListenerState, ListenerStatus } from "./contract.ts";
import { openOutbox, parseEventLine, type Outbox } from "./outbox.ts";

export const STDERR_TAIL_LINES = 40;
export const HEALTHY_RUN_MS = 120_000;
export const MAX_RESTART_DELAY_MS = 60_000;
const SIGNAL_THROTTLE_MS = 250;
const KILL_GRACE_MS = 5_000;

export interface ProcessIdentity {
  command: string | null;
}

export interface SupervisorOptions {
  dataDir: string;
  platform: NodeJS.Platform;
  nodePath: string;
  env(): NodeJS.ProcessEnv;
  onEvent(threadId: string): void;
  readIdentity(pid: number): Promise<ProcessIdentity | null>;
  now?(): number;
}

interface Entry {
  spec: DesiredListener;
  child: ChildProcess | null;
  state: ListenerState;
  pid: number | null;
  startedAt: number | null;
  restarts: number;
  failures: number;
  nextStartAt: number | null;
  lastExit: ListenerStatus["lastExit"];
  error: string | null;
  stderr: string[];
  timer: NodeJS.Timeout | null;
  stopping: boolean;
  exited: Promise<void>;
}

export interface Supervisor {
  sync(listeners: readonly DesiredListener[], acks: Readonly<Record<string, Ack>>): Omit<HostSyncOutput, "dataDir">;
  stopAll(): Promise<void>;
  size(): number;
}

export function interpreterFor(file: string, platform: NodeJS.Platform, nodePath: string): string[] {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return [nodePath];
  if (ext === ".ts" || ext === ".mts") return [nodePath, "--experimental-strip-types", "--no-warnings"];
  if (ext === ".py") return [platform === "win32" ? "python" : "python3"];
  if (ext === ".sh") return ["bash"];
  if (ext === ".ps1") {
    return platform === "win32"
      ? ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]
      : ["pwsh", "-NoProfile", "-File"];
  }
  return [];
}

export function restartDelayMs(failures: number): number {
  return Math.min(MAX_RESTART_DELAY_MS, 1000 * 2 ** Math.min(Math.max(failures - 1, 0), 6));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function createSupervisor(options: SupervisorOptions): Supervisor {
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const outboxes = new Map<string, Outbox>();
  const signalTimers = new Map<string, NodeJS.Timeout>();
  const listenersDir = path.join(options.dataDir, "listeners");

  const folderOf = (threadId: string) => {
    if (!/^[A-Za-z0-9_-]+$/.test(threadId)) throw new Error(`Invalid thread id: ${threadId}`);
    return path.join(listenersDir, threadId);
  };
  const outboxOf = (threadId: string) => {
    let outbox = outboxes.get(threadId);
    if (!outbox) {
      outbox = openOutbox(path.join(folderOf(threadId), "outbox.json"));
      outboxes.set(threadId, outbox);
    }
    return outbox;
  };
  const pidFileOf = (threadId: string) => path.join(folderOf(threadId), "listener.pid.json");

  const killTree = (pid: number) => {
    if (options.platform === "win32") {
      execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => undefined);
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        return;
      }
    }
    setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          return;
        }
      }
    }, KILL_GRACE_MS).unref();
  };

  const killOrphan = async (threadId: string) => {
    const file = pidFileOf(threadId);
    let recorded: { pid: number; script: string };
    try {
      recorded = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return;
    }
    fs.rmSync(file, { force: true });
    if (typeof recorded.pid !== "number" || !isAlive(recorded.pid)) return;
    const identity = await options.readIdentity(recorded.pid).catch(() => null);
    if (identity?.command && identity.command.includes(path.basename(recorded.script))) killTree(recorded.pid);
  };

  const signal = (threadId: string) => {
    if (signalTimers.has(threadId)) return;
    signalTimers.set(threadId, setTimeout(() => {
      signalTimers.delete(threadId);
      options.onEvent(threadId);
    }, SIGNAL_THROTTLE_MS));
  };

  const resolveScript = (entry: Entry, folder: string) => {
    const { source } = entry.spec;
    if (source.kind === "path") return source.path;
    const name = path.basename(source.name);
    if (!/^[\w.-]+$/.test(name)) throw new Error(`Invalid script name: ${source.name}`);
    const file = path.join(folder, name);
    let current: string | null = null;
    try {
      current = fs.readFileSync(file, "utf8");
    } catch {
      current = null;
    }
    if (current !== source.content) fs.writeFileSync(file, source.content);
    return file;
  };

  const scheduleRestart = (entry: Entry) => {
    if (entry.stopping) return;
    const ranMs = entry.startedAt === null ? 0 : now() - entry.startedAt;
    if (ranMs >= HEALTHY_RUN_MS) entry.failures = 0;
    entry.failures += 1;
    entry.restarts += 1;
    const delay = restartDelayMs(entry.failures);
    entry.state = entry.failures >= 3 ? "crashing" : "restarting";
    entry.nextStartAt = now() + delay;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void start(entry);
    }, delay);
  };

  const start = async (entry: Entry) => {
    const { threadId } = entry.spec;
    entry.state = entry.restarts === 0 ? "starting" : entry.state;
    entry.nextStartAt = null;
    let script: string;
    let folder: string;
    try {
      folder = folderOf(threadId);
      fs.mkdirSync(path.join(folder, "state"), { recursive: true });
      script = resolveScript(entry, folder);
      if (!fs.existsSync(script)) throw new Error(`Script not found: ${script}`);
      await killOrphan(threadId);
    } catch (error) {
      entry.error = errorText(error);
      entry.startedAt = null;
      scheduleRestart(entry);
      return;
    }
    if (entry.stopping) return;
    const argv = [...(entry.spec.interpreter ?? interpreterFor(script, options.platform, options.nodePath)), script, ...entry.spec.args];
    const outbox = outboxOf(threadId);
    let child: ChildProcess;
    let finish: () => void = () => undefined;
    entry.exited = new Promise<void>((resolve) => {
      finish = resolve;
    });
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: entry.spec.cwd ?? folder,
        env: {
          ...options.env(),
          BB_THREAD_ID: threadId,
          ALWAYS_ON_THREAD_ID: threadId,
          ALWAYS_ON_FOLDER: folder,
          ALWAYS_ON_STATE_DIR: path.join(folder, "state"),
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: options.platform !== "win32",
        windowsHide: true,
      });
    } catch (error) {
      finish();
      entry.error = errorText(error);
      entry.startedAt = null;
      scheduleRestart(entry);
      return;
    }
    entry.child = child;
    entry.pid = child.pid ?? null;
    entry.startedAt = now();
    entry.error = null;
    if (child.pid !== undefined) fs.writeFileSync(pidFileOf(threadId), JSON.stringify({ pid: child.pid, script }));
    let settled = false;
    const onExit = (code: number | null, exitSignal: string | null, error?: Error) => {
      if (settled) return;
      settled = true;
      entry.child = null;
      entry.pid = null;
      entry.lastExit = { code, signal: exitSignal, at: now() };
      if (error) entry.error = error.message;
      fs.rmSync(pidFileOf(threadId), { force: true });
      finish();
      scheduleRestart(entry);
    };
    child.once("error", (error) => onExit(null, null, error));
    child.once("exit", (code, exitSignal) => onExit(code, exitSignal));
    if (child.stdout) {
      createInterface({ input: child.stdout }).on("line", (line) => {
        const parsed = parseEventLine(line);
        if (!parsed) return;
        outbox.push(parsed.text, parsed.id, now());
        signal(threadId);
      });
    }
    if (child.stderr) {
      createInterface({ input: child.stderr }).on("line", (line) => {
        if (!line.trim()) return;
        entry.stderr.push(line.slice(0, 500));
        if (entry.stderr.length > STDERR_TAIL_LINES) entry.stderr.splice(0, entry.stderr.length - STDERR_TAIL_LINES);
      });
    }
    entry.state = entry.failures >= 3 ? "crashing" : "running";
    setTimeout(() => {
      if (entry.child === child && !settled) entry.state = "running";
    }, HEALTHY_RUN_MS).unref();
  };

  const stop = (entry: Entry) => {
    entry.stopping = true;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    const pid = entry.child?.pid;
    if (pid !== undefined) killTree(pid);
    return entry.exited;
  };

  const create = (spec: DesiredListener): Entry => {
    const entry: Entry = {
      spec, child: null, state: "starting", pid: null, startedAt: null, restarts: 0, failures: 0,
      nextStartAt: null, lastExit: null, error: null, stderr: [], timer: null, stopping: false,
      exited: Promise.resolve(),
    };
    entries.set(spec.threadId, entry);
    return entry;
  };

  const replace = async (previous: Entry, next: Entry) => {
    await stop(previous);
    if (entries.get(next.spec.threadId) === next && !next.stopping) await start(next);
  };

  const reapOrphans = (desired: ReadonlySet<string>) => {
    let names: string[];
    try {
      names = fs.readdirSync(listenersDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (desired.has(name) || entries.has(name)) continue;
      void killOrphan(name).catch(() => undefined);
    }
  };

  const statusOf = (entry: Entry): ListenerStatus => ({
    state: entry.state,
    revision: entry.spec.revision,
    pid: entry.pid,
    startedAt: entry.child ? entry.startedAt : null,
    restarts: entry.restarts,
    nextStartAt: entry.nextStartAt,
    lastExit: entry.lastExit,
    error: entry.error,
    stderrTail: [...entry.stderr],
    folder: folderOf(entry.spec.threadId),
  });

  return {
    sync(listeners, acks) {
      const desired = new Map(listeners.map((spec) => [spec.threadId, spec]));
      for (const [threadId, entry] of entries) {
        if (!desired.has(threadId)) {
          entries.delete(threadId);
          void stop(entry);
        }
      }
      for (const spec of listeners) {
        const existing = entries.get(spec.threadId);
        if (existing && existing.spec.revision === spec.revision) continue;
        const entry = create(spec);
        if (existing) void replace(existing, entry);
        else void start(entry);
      }
      reapOrphans(new Set(desired.keys()));
      for (const [threadId, ack] of Object.entries(acks)) {
        if (desired.has(threadId)) outboxOf(threadId).ack(ack);
      }
      const statuses: Record<string, ListenerStatus> = {};
      const snapshots: HostSyncOutput["outboxes"] = {};
      for (const threadId of desired.keys()) {
        const entry = entries.get(threadId);
        if (entry) statuses[threadId] = statusOf(entry);
        snapshots[threadId] = outboxOf(threadId).snapshot();
      }
      return { listeners: statuses, outboxes: snapshots };
    },
    async stopAll() {
      const pending = [...entries.values()].map((entry) => stop(entry));
      entries.clear();
      for (const timer of signalTimers.values()) clearTimeout(timer);
      signalTimers.clear();
      await Promise.race([
        Promise.all(pending),
        new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS + 1000).unref()),
      ]);
    },
    size() {
      return entries.size;
    },
  };
}
