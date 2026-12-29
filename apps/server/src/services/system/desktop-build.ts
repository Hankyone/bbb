import { getLatestSessionForHost } from "@bb/db";
import type { PrivateDesktopBuild } from "@bb/server-contract";
import type { ServerAppDeps } from "../../types.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import { requireDaemonFileContentResult } from "../hosts/daemon-file-response.js";
import { listPublicHostsWithStatus } from "../lib/entity-lookup.js";
import { joinHostPathSegments } from "../lib/host-path.js";
import { privateBuildMarkerSchema } from "./private-build.js";

// Desktop apps are staged on the machine that runs them: the Mac builds its
// signed app with morph, and the Windows server PC builds its app while staging
// a server build. The server reads each marker through that machine's daemon
// so the desktop app can install it with one click.
const READ_TIMEOUT_MS = 5_000;

const DESKTOP_PLATFORMS = {
  darwin: {
    platform: "macos",
    markerFile: "private-build.json",
    installerArgv: (installerPath: string) => ["/bin/zsh", installerPath],
  },
  win32: {
    platform: "windows",
    markerFile: "private-desktop-build.json",
    installerArgv: (installerPath: string) => [
      "powershell.exe",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      installerPath,
    ],
  },
} as const;

type DesktopHostPlatform = keyof typeof DESKTOP_PLATFORMS;

type DesktopMarker = ReturnType<typeof privateBuildMarkerSchema.parse>;

async function readDesktopMarker(
  deps: ServerAppDeps,
  hostId: string,
  hostPlatform: DesktopHostPlatform,
): Promise<DesktopMarker | null> {
  const session = getLatestSessionForHost(deps.db, { hostId });
  if (session === null) return null;
  try {
    const result = requireDaemonFileContentResult(
      await callHostRetryableOnlineRpc(deps, {
        hostId,
        timeoutMs: READ_TIMEOUT_MS,
        command: {
          type: "host.read_file",
          followRootSymlink: false,
          path: joinHostPathSegments(
            session.dataDir,
            DESKTOP_PLATFORMS[hostPlatform].markerFile,
          ),
        },
      }),
    );
    const text =
      result.contentEncoding === "base64"
        ? Buffer.from(result.content, "base64").toString("utf8")
        : result.content;
    const marker = privateBuildMarkerSchema.safeParse(JSON.parse(text));
    if (!marker.success) return null;
    const { existence } = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: READ_TIMEOUT_MS,
      command: {
        type: "host.paths_exist",
        paths: [marker.data.stagedBuildPath, marker.data.installerPath],
      },
    });
    return marker.data.state === "building" ||
      (existence[marker.data.stagedBuildPath] &&
        existence[marker.data.installerPath])
      ? marker.data
      : null;
  } catch {
    return null;
  }
}

function isDesktopHostPlatform(
  platform: string | null,
): platform is DesktopHostPlatform {
  return platform !== null && Object.hasOwn(DESKTOP_PLATFORMS, platform);
}

function desktopHosts(deps: ServerAppDeps) {
  return listPublicHostsWithStatus(deps).flatMap((host) =>
    isDesktopHostPlatform(host.platform) &&
    host.status === "connected" &&
    host.lifecycle.phase === "active"
      ? [{ ...host, platform: host.platform }]
      : [],
  );
}

/**
 * Desktop builds staged on connected Macs and Windows PCs. A build is only offered once the
 * server runs the same version, so the client never gets ahead of its server.
 */
export async function readPrivateDesktopBuilds(
  deps: ServerAppDeps,
): Promise<PrivateDesktopBuild[]> {
  const builds = await Promise.all(
    desktopHosts(deps).map(async (host) => {
      const marker = await readDesktopMarker(deps, host.id, host.platform);
      if (marker === null || marker.version !== deps.config.appVersion) {
        return null;
      }
      return {
        hostId: host.id,
        hostName: host.name,
        platform: DESKTOP_PLATFORMS[host.platform].platform,
        state: marker.state,
        version: marker.version,
        builtAt: marker.builtAt ?? null,
        changelog: marker.changelog,
      } satisfies PrivateDesktopBuild;
    }),
  );
  return builds.filter((build) => build !== null);
}

/** Runs the machine's installer in a terminal so it outlives the app it replaces. */
export async function startPrivateDesktopBuildInstall(
  deps: ServerAppDeps,
  hostId: string,
): Promise<void> {
  const host = desktopHosts(deps).find((candidate) => candidate.id === hostId);
  const marker = host
    ? await readDesktopMarker(deps, hostId, host.platform)
    : null;
  if (host === undefined || marker === null || marker.state !== "ready") {
    throw new Error("No desktop build is ready to install on this machine");
  }
  await deps.terminalSessions.createTerminal({
    payload: {
      cols: 120,
      rows: 30,
      start: {
        mode: "argv",
        argv: DESKTOP_PLATFORMS[host.platform].installerArgv(
          marker.installerPath,
        ),
      },
      target: { kind: "host_path", hostId, cwd: null },
      title: `Install BB ${marker.version} desktop app`,
    },
  });
}
