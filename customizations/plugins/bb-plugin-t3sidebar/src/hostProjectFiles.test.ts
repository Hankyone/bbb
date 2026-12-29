import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findProjectIcon, findProjectIconInFiles } from "./findProjectIcon";
import { createHostProjectFiles, type HostFilesSdk } from "./hostProjectFiles";

const fixturesPath = fileURLToPath(
  new URL("./test-fixtures/project-icons", import.meta.url),
);

function httpError(status: number, code: string | null): Error {
  return Object.assign(new Error(`HTTP ${status}`), { status, code });
}

function fileResult(filePath: string, content: Buffer) {
  return {
    path: filePath,
    content: content.toString("base64"),
    contentEncoding: "base64" as const,
    sizeBytes: content.length,
    sha256: "",
  };
}

function diskHost(): HostFilesSdk {
  return {
    hosts: {
      pathsExist: async ({ paths }) => ({
        existence: Object.fromEntries(paths.map((p) => [p, fs.existsSync(p)])),
      }),
      directory: async ({ path: directory = "/" }) => ({
        directory,
        parent: null,
        roots: [],
        entries: fs
          .readdirSync(directory, { withFileTypes: true })
          .map((entry) => ({
            kind: entry.isDirectory()
              ? ("directory" as const)
              : ("file" as const),
            name: entry.name,
            path: path.join(directory, entry.name),
          })),
      }),
    },
    files: {
      read: async ({ path: filePath }) => {
        if (!fs.existsSync(filePath)) throw httpError(404, "ENOENT");
        return fileResult(filePath, fs.readFileSync(filePath));
      },
    },
  };
}

function windowsHost(files: Record<string, string>) {
  const directories = new Set<string>();
  for (const filePath of Object.keys(files)) {
    for (
      let dir = path.win32.dirname(filePath);
      !directories.has(dir) && dir !== path.win32.dirname(dir);
      dir = path.win32.dirname(dir)
    ) {
      directories.add(dir);
    }
  }
  const requested: string[] = [];
  const reads: Array<{ hostId?: string; path: string }> = [];
  const sdk: HostFilesSdk = {
    hosts: {
      pathsExist: async ({ paths }) => {
        requested.push(...paths);
        return {
          existence: Object.fromEntries(
            paths.map((p) => [p, p in files || directories.has(p)]),
          ),
        };
      },
      directory: async () => {
        throw httpError(502, "ENOENT");
      },
    },
    files: {
      read: async ({ hostId, path: filePath }) => {
        requested.push(filePath);
        reads.push({ hostId, path: filePath });
        const content = files[filePath];
        if (content === undefined) throw httpError(404, "ENOENT");
        return fileResult(filePath, Buffer.from(content));
      },
    },
  };
  return { sdk, requested, reads };
}

describe("host project files", () => {
  it("finds the same icons through the host file API as on local disk", async () => {
    for (const fixture of ["monorepo", "brand-over-apple", "typescript"]) {
      const projectPath = path.join(fixturesPath, fixture);
      await expect(
        findProjectIconInFiles(
          projectPath,
          createHostProjectFiles(diskHost(), "host_mac"),
        ),
      ).resolves.toEqual(findProjectIcon(projectPath));
    }
  });

  it("reads a Windows-hosted project with Windows paths on its own host", async () => {
    const host = windowsHost({
      "C:\\Users\\Example\\shop\\package.json": "{}",
      "C:\\Users\\Example\\shop\\web\\public\\favicon.svg":
        '<svg id="shop-icon"/>',
    });

    const result = await findProjectIconInFiles(
      "C:\\Users\\Example\\shop",
      createHostProjectFiles(host.sdk, "host_win"),
    );

    expect(result.kind).toBe("favicon");
    expect(result.svgData).toContain("shop-icon");
    expect(host.reads).toEqual([
      {
        hostId: "host_win",
        path: "C:\\Users\\Example\\shop\\web\\public\\favicon.svg",
      },
    ]);
    expect(host.requested.filter((p) => p.includes("/"))).toEqual([]);
  });

  it("skips unreadable files but gives up when the host is unreachable", async () => {
    const host = windowsHost({
      "C:\\p\\favicon.svg": "<svg/>",
      "C:\\p\\logo.svg": '<svg id="logo"/>',
    });
    host.sdk.files.read = async ({ path: filePath }) => {
      if (filePath.endsWith("favicon.svg")) throw httpError(502, "EACCES");
      return fileResult(filePath, Buffer.from('<svg id="logo"/>'));
    };
    const files = createHostProjectFiles(host.sdk, "host_win");

    await expect(findProjectIconInFiles("C:\\p", files)).resolves.toMatchObject(
      {
        kind: "favicon",
        svgData: '<svg id="logo"/>',
      },
    );

    host.sdk.files.read = async () => {
      throw httpError(502, "host_unavailable");
    };
    await expect(findProjectIconInFiles("C:\\p", files)).rejects.toThrow();
  });
});
