import { mkdir, readdir, rename, rmdir } from "node:fs/promises";
import path from "node:path";
import { definePlugin, killProcessesWithCwdUnder } from "@get-bb/plugin/host";
import { PersonalFolders } from "./contract.js";
import {
  archivedWorkspaceName,
  assertPersonalWorkspacePath,
  parseArchivedWorkspaceName,
  resolveArchiveRoot,
  resolveWorkspacePath,
} from "./host/paths.js";
import { removeTree } from "./host/remove-tree.js";

export const ARCHIVE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

async function listDirectory(target: string): Promise<string[] | null> {
  try {
    return await readdir(target);
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function pruneExpiredArchives(
  archiveRoot: string,
  now: number,
): Promise<void> {
  const entries = (await listDirectory(archiveRoot)) ?? [];
  await Promise.all(
    entries.map(async (entry) => {
      const parsed = parseArchivedWorkspaceName(entry);
      if (parsed === null || now - parsed.archivedAt < ARCHIVE_RETENTION_MS) {
        return;
      }
      await removeTree(path.join(archiveRoot, entry)).catch(() => undefined);
    }),
  );
}

async function newestArchive(
  archiveRoot: string,
  key: string,
): Promise<string | null> {
  let newest: { entry: string; archivedAt: number } | null = null;
  for (const entry of (await listDirectory(archiveRoot)) ?? []) {
    const parsed = parseArchivedWorkspaceName(entry);
    if (parsed === null || parsed.key !== key) continue;
    if (newest === null || parsed.archivedAt > newest.archivedAt) {
      newest = { entry, archivedAt: parsed.archivedAt };
    }
  }
  return newest === null ? null : path.join(archiveRoot, newest.entry);
}

export function createPersonalWorkspaceHostEntry(
  options: { now?: () => number } = {},
) {
  const now = options.now ?? Date.now;
  return definePlugin({
    provides: [PersonalFolders],
    apply({ paths, provide }) {
      provide(PersonalFolders, {
        async create(input) {
          const target = resolveWorkspacePath({
            dataDir: paths.dataDir,
            pathKey: input.pathKey,
          });
          await mkdir(target, { recursive: true });
          return { path: target };
        },

        async restore(input) {
          const dataDir = paths.dataDir;
          const archiveRoot = resolveArchiveRoot(dataDir);
          await pruneExpiredArchives(archiveRoot, now());
          const target =
            input.path === null
              ? resolveWorkspacePath({ dataDir, pathKey: input.pathKey })
              : assertPersonalWorkspacePath({ dataDir, path: input.path });
          const existing = await listDirectory(target);
          const archive = await newestArchive(
            archiveRoot,
            path.basename(target),
          );
          if (
            archive !== null &&
            (existing === null || existing.length === 0)
          ) {
            if (existing !== null) await rmdir(target);
            await mkdir(path.dirname(target), { recursive: true });
            await rename(archive, target);
            return { path: target, restored: true };
          }
          await mkdir(target, { recursive: true });
          return { path: target, restored: (existing ?? []).length > 0 };
        },

        async remove(input) {
          const dataDir = paths.dataDir;
          const archiveRoot = resolveArchiveRoot(dataDir);
          const archivedAt = now();
          await pruneExpiredArchives(archiveRoot, archivedAt);
          const target =
            input.path === null
              ? resolveWorkspacePath({ dataDir, pathKey: input.pathKey })
              : assertPersonalWorkspacePath({ dataDir, path: input.path });
          const entries = await listDirectory(target);
          if (entries === null) return { removed: false };
          await killProcessesWithCwdUnder({
            directories: [target],
          });
          if (entries.length === 0) {
            await removeTree(target);
            return { removed: true };
          }
          await mkdir(archiveRoot, { recursive: true });
          await rename(
            target,
            path.join(
              archiveRoot,
              archivedWorkspaceName(path.basename(target), archivedAt),
            ),
          );
          return { removed: true };
        },
      });
    },
  });
}

export default createPersonalWorkspaceHostEntry();
