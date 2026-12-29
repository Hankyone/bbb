import { experimental_execHostFileCallback as execFile } from "@get-bb/plugin-sdk/process";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveCodexHome } from "./codex-home.js";

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { encoding: "utf8", timeout: 3_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (
          error &&
          !(command === "lsof" && error.code === 1 && stderr.trim() === "")
        )
          reject(error);
        else resolve(stdout);
      },
    );
  });
}

export function hasExternalOwner(
  ownerPids: readonly number[],
  parents: ReadonlyMap<number, number>,
  daemonPid: number,
): boolean {
  return ownerPids.some((owner) => {
    const visited = new Set<number>();
    let pid = owner;
    while (pid > 1 && !visited.has(pid)) {
      if (pid === daemonPid) return false;
      visited.add(pid);
      pid = parents.get(pid) ?? 0;
    }
    return true;
  });
}

export async function readSessionOwnership(
  providerThreadId: string,
): Promise<{ externallyOwned: boolean }> {
  if (process.platform === "win32") return { externallyOwned: false };
  const lockPath = path.join(
    resolveCodexHome(os.homedir(), process.env),
    "thread-writer-locks",
    `${providerThreadId}.lock`,
  );
  try {
    await stat(lockPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { externallyOwned: false };
    throw error;
  }
  const owners = (await run("lsof", ["-t", "--", lockPath]))
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
  if (owners.length === 0) return { externallyOwned: false };
  const parents = new Map<number, number>();
  for (const line of (await run("ps", ["-axo", "pid=,ppid="]))
    .trim()
    .split("\n")) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (
      pid !== undefined &&
      parent !== undefined &&
      Number.isInteger(pid) &&
      Number.isInteger(parent)
    )
      parents.set(pid, parent);
  }
  return { externallyOwned: hasExternalOwner(owners, parents, process.ppid) };
}
