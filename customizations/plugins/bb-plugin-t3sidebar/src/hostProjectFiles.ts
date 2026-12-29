import { z } from "zod";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ProjectIconFiles } from "./findProjectIcon";

const PATHS_EXIST_BATCH_SIZE = 200;
const HOST_UNREACHABLE_CODES = new Set(["host_unavailable", "command_timeout"]);

const httpErrorSchema = z.object({
  status: z.number(),
  code: z.string().nullable(),
});

export type HostFilesSdk = {
  files: Pick<PluginBbSdk["files"], "read">;
  hosts: Pick<PluginBbSdk["hosts"], "pathsExist" | "directory">;
};

function isPathProblem(error: unknown): boolean {
  const parsed = httpErrorSchema.safeParse(error);
  if (!parsed.success) return false;
  const { status, code } = parsed.data;
  if (code !== null && HOST_UNREACHABLE_CODES.has(code)) return false;
  return status < 500 || (status === 502 && code !== null);
}

async function unlessPathProblem<T>(
  work: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isPathProblem(error)) return fallback;
    throw error;
  }
}

export function createHostProjectFiles(
  sdk: HostFilesSdk,
  hostId: string,
): ProjectIconFiles {
  return {
    async existing(paths) {
      const unique = [...new Set(paths)];
      const found = new Set<string>();
      for (
        let start = 0;
        start < unique.length;
        start += PATHS_EXIST_BATCH_SIZE
      ) {
        const { existence } = await sdk.hosts.pathsExist({
          hostId,
          paths: unique.slice(start, start + PATHS_EXIST_BATCH_SIZE),
        });
        for (const [path, exists] of Object.entries(existence)) {
          if (exists) found.add(path);
        }
      }
      return found;
    },
    read: (path, maxBytes) =>
      unlessPathProblem(async () => {
        const file = await sdk.files.read({ hostId, path });
        if (maxBytes !== null && file.sizeBytes > maxBytes) return null;
        return Buffer.from(file.content, file.contentEncoding);
      }, null),
    list: (path) =>
      unlessPathProblem(async () => {
        const { entries } = await sdk.hosts.directory({ hostId, path });
        return entries.map((entry) => ({
          name: entry.name,
          isDirectory: entry.kind === "directory",
        }));
      }, null),
  };
}
