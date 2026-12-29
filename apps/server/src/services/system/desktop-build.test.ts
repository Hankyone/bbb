import { noopNotifier, openSession, upsertHost } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@bb/host-daemon-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerAppDeps } from "../../types.js";
import {
  readPrivateDesktopBuilds,
  startPrivateDesktopBuildInstall,
} from "./desktop-build.js";

const files = new Map<string, string>();
const existing = new Set<string>();

const WINDOWS_DATA_DIR = "C:\\Users\\me\\.bb-machines\\me.getbb.app";

vi.mock("../lib/entity-lookup.js", () => ({
  listPublicHostsWithStatus: () => [
    {
      id: "mac",
      name: "Studio-Mac",
      platform: "darwin",
      status: "connected",
      lifecycle: { phase: "active" },
    },
    {
      id: "windows",
      name: "Windows",
      platform: "win32",
      status: "connected",
      lifecycle: { phase: "active" },
    },
    {
      id: "linux",
      name: "Ubuntu",
      platform: "linux",
      status: "connected",
      lifecycle: { phase: "active" },
    },
  ],
}));
vi.mock("../hosts/online-rpc.js", () => ({
  callHostRetryableOnlineRpc: async (
    _deps: unknown,
    args: { command: { type: string; path?: string; paths?: string[] } },
  ) => {
    if (args.command.type === "host.paths_exist") {
      return {
        existence: Object.fromEntries(
          (args.command.paths ?? []).map((path) => [path, existing.has(path)]),
        ),
      };
    }
    const content = files.get(args.command.path ?? "");
    if (content === undefined) throw new Error("ENOENT");
    return { content, contentEncoding: "utf8" };
  },
}));

const createTerminal = vi.fn(async () => ({}));
const db = createMigratedConnection();
for (const [hostId, dataDir] of [
  ["mac", "/Users/me/.bb"],
  ["windows", WINDOWS_DATA_DIR],
] as const) {
  upsertHost(db, noopNotifier, { id: hostId, name: hostId });
  openSession(db, {
    hostId,
    instanceId: `instance-${hostId}`,
    hostName: hostId,
    dataDir,
    protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
    heartbeatIntervalMs: 5_000,
    leaseTimeoutMs: 30_000,
  });
}
const deps = {
  db,
  config: { appVersion: "0.46.0" },
  terminalSessions: { createTerminal },
} as unknown as ServerAppDeps;

function stageMacBuild(version: string) {
  files.set(
    "/Users/me/.bb/private-build.json",
    JSON.stringify({
      state: "ready",
      version,
      repoRoot: "/Users/me/bb-custom",
      installerPath: "/Users/me/bb-desktop-build/install.sh",
      stagedBuildPath: "/Users/me/bb-desktop-build/bb.app",
      builtAt: 1,
      commit: "abc",
      changelog: ["Faster browser"],
    }),
  );
  existing.add("/Users/me/bb-desktop-build/install.sh");
  existing.add("/Users/me/bb-desktop-build/bb.app");
}

function stageWindowsMarker(file: string, installer: string) {
  files.set(
    `${WINDOWS_DATA_DIR}\\${file}`,
    JSON.stringify({
      state: "ready",
      version: "0.46.0",
      repoRoot: "C:\\Users\\me\\bb-custom",
      installerPath: installer,
      stagedBuildPath: `${WINDOWS_DATA_DIR}\\private-build-stage\\app`,
      builtAt: 2,
      commit: "def",
      changelog: [],
    }),
  );
  existing.add(installer);
  existing.add(`${WINDOWS_DATA_DIR}\\private-build-stage\\app`);
}

beforeEach(() => {
  files.clear();
  existing.clear();
  createTerminal.mockClear();
});

describe("private desktop builds", () => {
  it("offers a Mac build that matches the server version", async () => {
    stageMacBuild("0.46.0");
    await expect(readPrivateDesktopBuilds(deps)).resolves.toEqual([
      {
        hostId: "mac",
        hostName: "Studio-Mac",
        platform: "macos",
        state: "ready",
        version: "0.46.0",
        builtAt: 1,
        changelog: ["Faster browser"],
      },
    ]);
  });

  it("holds back a Mac build ahead of the server or missing its app", async () => {
    stageMacBuild("0.47.0");
    await expect(readPrivateDesktopBuilds(deps)).resolves.toEqual([]);

    stageMacBuild("0.46.0");
    existing.delete("/Users/me/bb-desktop-build/bb.app");
    await expect(readPrivateDesktopBuilds(deps)).resolves.toEqual([]);
  });

  it("runs the Mac installer in a machine terminal", async () => {
    stageMacBuild("0.46.0");
    await startPrivateDesktopBuildInstall(deps, "mac");
    expect(createTerminal).toHaveBeenCalledWith({
      payload: expect.objectContaining({
        start: {
          mode: "argv",
          argv: ["/bin/zsh", "/Users/me/bb-desktop-build/install.sh"],
        },
        target: { kind: "host_path", hostId: "mac", cwd: null },
      }),
    });
  });

  it("offers the Windows desktop build but never the server build staged beside it", async () => {
    stageWindowsMarker("private-build.json", "C:\\install-server.ps1");
    await expect(readPrivateDesktopBuilds(deps)).resolves.toEqual([]);
    await expect(
      startPrivateDesktopBuildInstall(deps, "windows"),
    ).rejects.toThrow("No desktop build is ready");

    stageWindowsMarker("private-desktop-build.json", "C:\\install-app.ps1");
    await expect(readPrivateDesktopBuilds(deps)).resolves.toEqual([
      expect.objectContaining({ hostId: "windows", platform: "windows" }),
    ]);
    await startPrivateDesktopBuildInstall(deps, "windows");
    expect(createTerminal).toHaveBeenCalledWith({
      payload: expect.objectContaining({
        start: {
          mode: "argv",
          argv: [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            "C:\\install-app.ps1",
          ],
        },
        target: { kind: "host_path", hostId: "windows", cwd: null },
      }),
    });
  });

  it("refuses to install when no Mac build is staged", async () => {
    await expect(startPrivateDesktopBuildInstall(deps, "mac")).rejects.toThrow(
      "No desktop build is ready",
    );
    expect(createTerminal).not.toHaveBeenCalled();
  });
});
