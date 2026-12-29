import path from "node:path";
import { execHostFile } from "./host-process.js";

export interface ProcessTableEntry {
  memoryBytes: number;
  parentPid: number;
  pid: number;
  startedAt: number | null;
}

export interface ProcessTreeMemory {
  memoryBytes: number;
  processCount: number;
}

const PROCESS_TABLE_TIMEOUT_MS = 15_000;
const PROCESS_TABLE_MAX_BUFFER = 16 * 1024 * 1024;

export function sumProcessTreeMemory(
  table: readonly ProcessTableEntry[],
  rootPids: readonly number[],
): Map<number, ProcessTreeMemory> {
  const byPid = new Map(table.map((entry) => [entry.pid, entry]));
  const children = new Map<number, ProcessTableEntry[]>();
  for (const entry of table) {
    if (entry.parentPid === entry.pid) continue;
    const parent = byPid.get(entry.parentPid);
    if (
      parent !== undefined &&
      parent.startedAt !== null &&
      entry.startedAt !== null &&
      entry.startedAt < parent.startedAt
    ) {
      continue;
    }
    const siblings = children.get(entry.parentPid);
    if (siblings === undefined) children.set(entry.parentPid, [entry]);
    else siblings.push(entry);
  }
  const result = new Map<number, ProcessTreeMemory>();
  for (const rootPid of rootPids) {
    const root = byPid.get(rootPid);
    if (root === undefined) continue;
    const seen = new Set<number>();
    const stack = [root];
    let memoryBytes = 0;
    while (stack.length > 0) {
      const entry = stack.pop();
      if (entry === undefined || seen.has(entry.pid)) continue;
      seen.add(entry.pid);
      memoryBytes += entry.memoryBytes;
      stack.push(...(children.get(entry.pid) ?? []));
    }
    result.set(rootPid, { memoryBytes, processCount: seen.size });
  }
  return result;
}

export function parseUnixProcessTable(stdout: string): ProcessTableEntry[] {
  const entries: ProcessTableEntry[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/u);
    if (match === null) continue;
    entries.push({
      pid: Number(match[1]),
      parentPid: Number(match[2]),
      memoryBytes: Number(match[3]) * 1024,
      startedAt: null,
    });
  }
  return entries;
}

export function parseWindowsProcessTable(stdout: string): ProcessTableEntry[] {
  const entries: ProcessTableEntry[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const match = line.trim().match(/^(\d+),(\d+),(\d+),(\d*)$/u);
    if (match === null) continue;
    const startedAt = match[4] === "" ? null : Number(match[4]);
    entries.push({
      pid: Number(match[1]),
      parentPid: Number(match[2]),
      memoryBytes: Number(match[3]),
      startedAt,
    });
  }
  return entries;
}

async function readWindowsProcessTable(): Promise<ProcessTableEntry[]> {
  const pending = execHostFile(
    path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      [
        "$ErrorActionPreference = 'Stop'",
        "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,CreationDate | ForEach-Object { $started = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { '' }; '{0},{1},{2},{3}' -f $_.ProcessId, $_.ParentProcessId, $_.WorkingSetSize, $started }",
      ].join("; "),
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: PROCESS_TABLE_TIMEOUT_MS,
      maxBuffer: PROCESS_TABLE_MAX_BUFFER,
    },
  );
  pending.child.stdin?.end();
  const { stdout } = await pending;
  return parseWindowsProcessTable(stdout);
}

async function readUnixProcessTable(): Promise<ProcessTableEntry[]> {
  const { stdout } = await execHostFile(
    "ps",
    ["-A", "-o", "pid=", "-o", "ppid=", "-o", "rss="],
    {
      timeout: PROCESS_TABLE_TIMEOUT_MS,
      maxBuffer: PROCESS_TABLE_MAX_BUFFER,
    },
  );
  return parseUnixProcessTable(stdout);
}

export async function readProcessTreeMemory(
  rootPids: readonly number[],
): Promise<Map<number, ProcessTreeMemory>> {
  if (rootPids.length === 0) return new Map();
  const table =
    process.platform === "win32"
      ? await readWindowsProcessTable()
      : await readUnixProcessTable();
  return sumProcessTreeMemory(table, rootPids);
}
