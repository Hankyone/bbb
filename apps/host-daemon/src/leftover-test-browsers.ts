import { lstat, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execHostFile, terminateWindowsProcessTrees } from "@bb/process-utils";
import { z } from "zod";
import { runtimeErrorLogFields } from "./error-utils.js";
import type { HostDaemonLogger } from "./logger.js";

const SCAN_INTERVAL_MS = 15 * 60_000;
const UNUSED_FOR_MS = 45 * 60_000;
const PROFILE_MADE_FOR_BROWSER_MS = 60_000;

const browserProcessSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.number(),
  parentStartedAt: z.number().nullable(),
  command: z.string(),
});

export type BrowserProcess = z.infer<typeof browserProcessSchema>;

export interface OrphanedTestBrowser {
  pid: number;
  startedAt: number;
  profilePath: string;
}

export interface LeftoverTestBrowserSystem {
  tempRoot(): Promise<string>;
  listBrowsers(): Promise<BrowserProcess[]>;
  listConnectedPids(): Promise<ReadonlySet<number>>;
  terminate(pid: number): Promise<boolean>;
  removeProfile(browser: OrphanedTestBrowser): Promise<void>;
}

const LIST_BROWSERS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "function Ms($d) { ([DateTimeOffset]$d).ToUnixTimeMilliseconds() }",
  `$found = @(Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe' OR Name = 'msedge.exe'" -Property ProcessId,ParentProcessId,CreationDate,CommandLine | Where-Object { $_.CommandLine -like '*--headless*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($_.ParentProcessId)" -Property CreationDate; @{ pid = $_.ProcessId; startedAt = (Ms $_.CreationDate); parentStartedAt = $(if ($parent -and $parent.CreationDate) { Ms $parent.CreationDate } else { $null }); command = $_.CommandLine } })`,
  "ConvertTo-Json -Compress -InputObject $found",
].join("; ");

function system32(...segments: string[]): string {
  return path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    ...segments,
  );
}

async function listBrowsers(): Promise<BrowserProcess[]> {
  const pending = execHostFile(
    system32("WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", LIST_BROWSERS_SCRIPT],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  pending.child.stdin?.end();
  const { stdout } = await pending;
  return z.array(browserProcessSchema).parse(JSON.parse(stdout));
}

export function parseConnectedPids(netstat: string): Set<number> {
  const listening = new Set<string>();
  const connected: { key: string; pid: number }[] = [];
  for (const line of netstat.split(/\r?\n/u)) {
    const match = line
      .trim()
      .match(/^TCP\s+\S+:(\d+)\s+\S+:(\d+)\s+\S+\s+(\d+)$/u);
    if (match === null) continue;
    const pid = Number(match[3]);
    const key = `${pid}:${match[1]}`;
    if (match[2] === "0") listening.add(key);
    else connected.push({ key, pid });
  }
  return new Set(
    connected.filter(({ key }) => listening.has(key)).map(({ pid }) => pid),
  );
}

async function listConnectedPids(): Promise<ReadonlySet<number>> {
  const { stdout } = await execHostFile(
    system32("NETSTAT.EXE"),
    ["-ano", "-p", "tcp"],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return parseConnectedPids(stdout);
}

export async function removeProfile(
  browser: OrphanedTestBrowser,
): Promise<void> {
  const stats = await lstat(browser.profilePath);
  if (
    !stats.isDirectory() ||
    stats.birthtimeMs < browser.startedAt - PROFILE_MADE_FOR_BROWSER_MS
  )
    return;
  await rm(browser.profilePath, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}

export const windowsTestBrowserSystem: LeftoverTestBrowserSystem = {
  tempRoot: () => realpath(tmpdir()),
  listBrowsers,
  listConnectedPids,
  terminate: (pid) => terminateWindowsProcessTrees([pid]),
  removeProfile,
};

function profilePathOf(command: string): string | null {
  const match = command.match(
    /\s(?:"--user-data-dir=([^"]+)"|--user-data-dir=(?:"([^"]+)"|(\S+)))/u,
  );
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function isInside(root: string, target: string): boolean {
  const relative = path.win32.relative(root, target);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith("..\\") &&
    !path.win32.isAbsolute(relative)
  );
}

export function findOrphanedTestBrowsers(
  processes: readonly BrowserProcess[],
  tempRoot: string,
): OrphanedTestBrowser[] {
  return processes.flatMap(({ pid, startedAt, parentStartedAt, command }) => {
    const profilePath = profilePathOf(command);
    const orphaned = parentStartedAt === null || parentStartedAt > startedAt;
    return orphaned &&
      /\s"?--headless(?:[="\s]|$)/u.test(command) &&
      !command.includes("--type=") &&
      profilePath !== null &&
      isInside(tempRoot, profilePath)
      ? [{ pid, startedAt, profilePath }]
      : [];
  });
}

export function createLeftoverTestBrowserCloser(args: {
  logger: HostDaemonLogger;
  nowMs: () => number;
  system: LeftoverTestBrowserSystem;
}): { scan(): Promise<void> } {
  const { logger, nowMs, system } = args;
  let unusedSince = new Map<string, number>();

  return {
    async scan() {
      const browsers = findOrphanedTestBrowsers(
        await system.listBrowsers(),
        await system.tempRoot(),
      );
      if (browsers.length === 0) {
        unusedSince = new Map();
        return;
      }
      const connected = await system.listConnectedPids();
      const now = nowMs();
      const next = new Map<string, number>();
      const closed: OrphanedTestBrowser[] = [];
      for (const browser of browsers) {
        if (connected.has(browser.pid)) continue;
        const key = `${browser.pid}:${browser.startedAt}`;
        const since = unusedSince.get(key) ?? now;
        if (
          now - since < UNUSED_FOR_MS ||
          !(await system.terminate(browser.pid))
        )
          next.set(key, since);
        else closed.push(browser);
      }
      unusedSince = next;
      if (closed.length === 0) return;
      logger.info(
        {
          count: closed.length,
          profiles: closed.map(({ profilePath }) => profilePath),
        },
        "Closed hidden test browsers that nothing was using",
      );
      for (const browser of closed) {
        await system.removeProfile(browser).catch((error: unknown) => {
          logger.warn(
            {
              ...runtimeErrorLogFields(error),
              profilePath: browser.profilePath,
            },
            "Could not delete a closed test browser's temporary profile",
          );
        });
      }
    },
  };
}

export function startLeftoverTestBrowserCloser(args: {
  logger: HostDaemonLogger;
}): { stop(): void } {
  if (process.platform !== "win32") return { stop() {} };
  const closer = createLeftoverTestBrowserCloser({
    logger: args.logger,
    nowMs: Date.now,
    system: windowsTestBrowserSystem,
  });
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void closer
      .scan()
      .catch((error: unknown) => {
        args.logger.warn(
          runtimeErrorLogFields(error),
          "Could not look for leftover test browsers",
        );
      })
      .finally(() => {
        running = false;
      });
  }, SCAN_INTERVAL_MS);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}
