import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { GitState, ProjectLocation } from "./contract";

const execFileAsync = promisify(execFile);

const UNTRACKED_FILE_CAP = 40;
const UNTRACKED_BYTE_CAP = 64 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const fetchAttempts = new Map<string, number>();

function gitFailure(error: unknown): Error {
  const output =
    error && typeof error === "object"
      ? ["stderr", "stdout"]
          .map((key) => Reflect.get(error, key))
          .filter((value): value is string => typeof value === "string")
          .join("\n")
      : "";
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("hint:"));
  const line =
    lines.find((candidate) => /^(fatal|error):|^CONFLICT|^! /.test(candidate)) ??
    lines[0];
  if (line) return new Error(line.replace(/^(fatal|error):\s*/, ""));
  return error instanceof Error ? error : new Error(String(error));
}

export async function git(
  repo: string,
  args: string[],
  timeout = 8000,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", ["-C", repo, ...args], {
    timeout,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  }).catch((error: unknown) => {
    throw gitFailure(error);
  });
}

export async function gitText(repo: string, args: string[], timeout = 8000): Promise<string | null> {
  try {
    const { stdout } = await git(repo, args, timeout);
    const value = stdout.trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function emptyGitState<Kind extends ProjectLocation["git"]>(git: Kind) {
  return {
    branch: null,
    upstream: false,
    dirty: 0,
    insertions: 0,
    deletions: 0,
    ahead: 0,
    behind: 0,
    remote: false,
    upstreamAt: null,
    upstreamSubject: null,
    git,
  };
}

function sumNumstat(text: string | null): { insertions: number; deletions: number } {
  let insertions = 0;
  let deletions = 0;
  if (!text) return { insertions, deletions };
  for (const line of text.split("\n")) {
    const [added, removed] = line.split("\t");
    if (added && added !== "-") insertions += Number(added) || 0;
    if (removed && removed !== "-") deletions += Number(removed) || 0;
  }
  return { insertions, deletions };
}

function countTextLines(text: string): number {
  if (text.length === 0) return 0;
  const parts = text.split("\n");
  return text.endsWith("\n") ? parts.length - 1 : parts.length;
}

export function parseStatus(text: string): {
  branch: string | null;
  upstream: boolean;
  ahead: number;
  behind: number;
  dirty: number;
  hasTrackedChanges: boolean;
  untracked: string[];
} {
  let branch: string | null = null;
  let upstream = false;
  let ahead = 0;
  let behind = 0;
  let dirty = 0;
  let hasTrackedChanges = false;
  const untracked: string[] = [];

  for (const line of text.split("\n")) {
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      const name = line.slice("# branch.head ".length).trim();
      branch = name === "(detached)" ? "detached" : name;
      continue;
    }
    if (line.startsWith("# branch.upstream ")) {
      upstream = true;
      continue;
    }
    if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+)\s+-(\d+)/.exec(line);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
      continue;
    }
    if (line.startsWith("#")) continue;
    dirty += 1;
    if (line.startsWith("? ")) untracked.push(line.slice(2));
    else if (line.startsWith("1 ") || line.startsWith("2 ") || line.startsWith("u ")) {
      hasTrackedChanges = true;
    }
  }

  return { branch, upstream, ahead, behind, dirty, hasTrackedChanges, untracked };
}

async function untrackedInsertions(repoPath: string, files: string[]): Promise<number> {
  let insertions = 0;
  for (const rel of files.slice(0, UNTRACKED_FILE_CAP)) {
    if (!rel) continue;
    const filePath = path.join(repoPath, rel);
    try {
      const info = await stat(filePath);
      if (!info.isFile() || info.size === 0 || info.size > UNTRACKED_BYTE_CAP) continue;
      const buf = await readFile(filePath);
      if (buf.includes(0)) continue;
      insertions += countTextLines(buf.toString("utf8"));
    } catch {
    }
  }
  return insertions;
}

async function fetchIfStale(repoPath: string, maxAgeMs: number): Promise<void> {
  const fetchHead = await gitText(repoPath, ["rev-parse", "--git-path", "FETCH_HEAD"]);
  if (!fetchHead) return;
  const fetchedAt = await stat(path.resolve(repoPath, fetchHead)).then(
    (info) => info.mtimeMs,
    () => 0,
  );
  const lastTry = Math.max(fetchedAt, fetchAttempts.get(repoPath) ?? 0);
  if (Date.now() - lastTry < maxAgeMs) return;
  fetchAttempts.set(repoPath, Date.now());
  await git(repoPath, ["fetch", "--quiet", "--prune"], FETCH_TIMEOUT_MS).catch(() => undefined);
}

export async function inspectRepo(repoPath: string, maxFetchAgeMs: number): Promise<GitState> {
  const remotes = await gitText(repoPath, ["remote"]);
  if (remotes) await fetchIfStale(repoPath, maxFetchAgeMs);
  const status = await gitText(repoPath, ["status", "--porcelain=v2", "--branch"]);
  if (status == null) return emptyGitState("not-git");

  const parsed = parseStatus(status);
  const [tracked, extraInsertions, tip] = await Promise.all([
    parsed.hasTrackedChanges
      ? gitText(repoPath, ["diff", "--numstat", "HEAD"]).then(sumNumstat)
      : Promise.resolve({ insertions: 0, deletions: 0 }),
    parsed.untracked.length > 0
      ? untrackedInsertions(repoPath, parsed.untracked)
      : Promise.resolve(0),
    parsed.upstream
      ? gitText(repoPath, ["log", "-1", "--format=%ct%x09%s", "@{upstream}"])
      : Promise.resolve(null),
  ]);
  const tab = tip?.indexOf("\t") ?? -1;

  return {
    branch: parsed.branch,
    upstream: parsed.upstream,
    dirty: parsed.dirty,
    insertions: tracked.insertions + extraInsertions,
    deletions: tracked.deletions,
    ahead: parsed.ahead,
    behind: parsed.behind,
    remote: Boolean(remotes),
    upstreamAt: tip && tab > 0 ? Number(tip.slice(0, tab)) * 1000 : null,
    upstreamSubject: tip && tab > 0 ? tip.slice(tab + 1) || null : null,
    git: "ok",
  };
}

export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const out = new Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      out[index] = await worker(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return out;
}
