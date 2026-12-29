import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { git, gitText, parseStatus } from "./inspect";

const execFileAsync = promisify(execFile);

const BACKUP_FETCH_TIMEOUT_MS = 30_000;
const TRASH_TIMEOUT_MS = 10 * 60 * 1000;

function comparable(value: string): string {
  const resolved = path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" || process.platform === "darwin"
    ? resolved.toLowerCase()
    : resolved;
}

function contains(parent: string, child: string): boolean {
  const outer = comparable(parent);
  const inner = comparable(child);
  return inner === outer || inner.startsWith(`${outer}${path.sep}`);
}

export function isProtectedPath(folder: string): boolean {
  const resolved = path.resolve(folder);
  const { root } = path.parse(resolved);
  const depth = resolved
    .slice(root.length)
    .split(/[\\/]+/)
    .filter(Boolean).length;
  return depth < 2 || contains(resolved, os.homedir());
}

async function isDirectory(folder: string): Promise<boolean> {
  return stat(folder).then(
    (info) => info.isDirectory(),
    () => false,
  );
}

export async function backupState(folder: string) {
  const empty = { git: false, remote: false, dirty: 0, unpushed: 0, stashes: 0 };
  const protectedPath = isProtectedPath(folder);
  if (!(await isDirectory(folder)))
    return { exists: false, protectedPath, ...empty };
  const remotes = await gitText(folder, ["remote"]);
  if (remotes)
    await git(folder, ["fetch", "--all", "--prune", "--quiet"], BACKUP_FETCH_TIMEOUT_MS).catch(
      () => undefined,
    );
  const status = await gitText(folder, ["status", "--porcelain=v2"]);
  if (status === null) {
    const isRepo = await gitText(folder, ["rev-parse", "--git-dir"]);
    if (!isRepo) return { exists: true, protectedPath, ...empty };
  }
  const [unpushed, stashes] = await Promise.all([
    gitText(folder, ["rev-list", "--count", "--branches", "--not", "--remotes"]),
    gitText(folder, ["stash", "list"]),
  ]);
  return {
    exists: true,
    protectedPath,
    git: true,
    remote: Boolean(remotes),
    dirty: status ? parseStatus(status).dirty : 0,
    unpushed: Number(unpushed) || 0,
    stashes: stashes ? stashes.split("\n").length : 0,
  };
}

async function sendToTrash(folder: string): Promise<void> {
  const options = { timeout: TRASH_TIMEOUT_MS, windowsHide: true };
  if (process.platform === "win32") {
    await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:BB_TRASH_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')",
      ],
      { ...options, env: { ...process.env, BB_TRASH_PATH: folder } },
    );
  } else if (process.platform === "darwin") {
    if (existsSync("/usr/bin/trash"))
      await execFileAsync("/usr/bin/trash", [folder], options);
    else
      await execFileAsync(
        "osascript",
        [
          "-e",
          "on run argv",
          "-e",
          'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)',
          "-e",
          "end run",
          folder,
        ],
        options,
      );
  } else {
    await execFileAsync("gio", ["trash", folder], options);
  }
}

export async function trashFolder(folder: string): Promise<void> {
  if (isProtectedPath(folder))
    throw new Error(`Refusing to move ${folder} to the Trash`);
  if (!(await isDirectory(folder))) return;
  await sendToTrash(folder);
  if (await isDirectory(folder))
    throw new Error(`${folder} is still there after moving it to the Trash`);
}
