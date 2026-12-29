import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  privateBuildInstallSchema,
  type PrivateBuildInstall,
  type PrivateBuildStatusResponse,
} from "@bb/server-contract";

const MARKER_FILE_NAME = "private-build.json";
const SOURCE_FILE_NAME = "private-build-source.json";
const INSTALL_FILE_NAME = "private-build-install.json";
const INSTALL_LOG_FILE_NAME = "bb-morph-install.log";
const BUILDING_STALE_AFTER_MS = 2 * 60 * 60 * 1000;
const INSTALL_STALE_AFTER_MS = 15 * 60 * 1000;
const FAILED_INSTALL_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export const privateBuildMarkerSchema = z.object({
  state: z.enum(["building", "ready"]),
  version: z.string(),
  repoRoot: z.string().min(1),
  installerPath: z.string().min(1),
  stagedBuildPath: z.string().min(1),
  builtAt: z.number().optional(),
  commit: z.string().nullable().default(null),
  baseCommit: z.string().nullable().default(null),
  changelog: z.array(z.string().max(300)).max(20).default([]),
});

const privateBuildSourceSchema = z.object({
  projectId: z.string().min(1),
  repoRoot: z.string().min(1),
});

export function readPrivateBuildSource(dataDir: string) {
  try {
    return privateBuildSourceSchema.parse(
      JSON.parse(readFileSync(join(dataDir, SOURCE_FILE_NAME), "utf8")),
    );
  } catch {
    return null;
  }
}

export function privateBuildUpdatePrompt(
  version: string,
  platform: NodeJS.Platform,
): string {
  const windows = platform === "win32";
  const prepare = windows
    ? `bash customizations/scripts/prepare-upgrade.sh ${version} --report`
    : `customizations/scripts/prepare-upgrade.sh ${version} --report`;
  const stage = windows
    ? "This checkout is on the Windows PC that runs the BB server. Commit, then run the validation gate and stage the server build with `powershell -NoProfile -ExecutionPolicy Bypass -File customizations/scripts/windows/stage-server-build.ps1 -Full`, and push."
    : "Pass the validation gate, commit, stage the signed build with morph, and check it on isolated data.";
  const desktop = windows
    ? " If the release changes the desktop app itself (apps/desktop, the desktop browser, preload, or the Electron shell), tell me: staging builds the Mac and Windows desktop apps, which I install from the Mac and Windows app chips."
    : "";
  return [
    `Update this private BB checkout to official release ${version}.`,
    "",
    `Use the bb-upgrade skill and CUSTOM_BUILD.md. Start with \`${prepare}\`, then use the upgrade scripts for every repeatable step. If a script is wrong or missing a step, fix the script rather than working around it.`,
    "",
    `Adopt upstream wherever it now covers a private patch, keep the private behavior it still lacks, and resolve conflicts deliberately. ${stage} Give the staged build a short, high-level changelog covering everything since the installed build.${desktop}`,
    "",
    "Leave installation and restarting BB to me. When you finish, tell me what's new for me, what changed in behavior I rely on, and anything that needs my decision.",
    "",
    "Once I have installed it and say it works, get the public release ready as described under Public release in CUSTOM_BUILD.md, and ask me before you publish it.",
  ].join("\n");
}

type PrivateBuildMarker = z.infer<typeof privateBuildMarkerSchema>;

type StagedPrivateBuildStatus = Omit<
  PrivateBuildStatusResponse,
  "desktop" | "runningThreadCount"
>;

const NO_PRIVATE_BUILD: StagedPrivateBuildStatus = {
  state: "none",
  version: null,
  builtAt: null,
  commit: null,
  baseCommit: null,
  changelog: [],
  updateProjectId: null,
  install: null,
};

interface MarkerFile {
  marker: PrivateBuildMarker;
  mtimeMs: number;
}

function markerPath(dataDir: string): string {
  return join(dataDir, MARKER_FILE_NAME);
}

function readMarkerFile(dataDir: string): MarkerFile | null {
  const path = markerPath(dataDir);
  let raw: string;
  let mtimeMs: number;
  try {
    raw = readFileSync(path, "utf8");
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    return null;
  }
  try {
    const parsed = privateBuildMarkerSchema.safeParse(JSON.parse(raw));
    return parsed.success ? { marker: parsed.data, mtimeMs } : null;
  } catch {
    return null;
  }
}

function installPath(dataDir: string): string {
  return join(dataDir, INSTALL_FILE_NAME);
}

export function readPrivateBuildInstall(
  dataDir: string,
  now = Date.now(),
): PrivateBuildInstall | null {
  try {
    const raw = readFileSync(installPath(dataDir), "utf8").replace(
      /^\uFEFF/u,
      "",
    );
    const parsed = privateBuildInstallSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const staleAfter =
      parsed.data.phase === "failed"
        ? FAILED_INSTALL_STALE_AFTER_MS
        : INSTALL_STALE_AFTER_MS;
    return now - parsed.data.updatedAt > staleAfter ? null : parsed.data;
  } catch {
    return null;
  }
}

function writePrivateBuildInstall(
  dataDir: string,
  install: PrivateBuildInstall,
): void {
  const path = installPath(dataDir);
  const tempPath = `${path}.${process.pid}.tmp`;
  writeFileSync(tempPath, JSON.stringify(install), "utf8");
  renameSync(tempPath, path);
}

export function readPrivateBuildStatus(
  dataDir: string,
): StagedPrivateBuildStatus {
  const empty = {
    ...NO_PRIVATE_BUILD,
    updateProjectId: readPrivateBuildSource(dataDir)?.projectId ?? null,
    install: readPrivateBuildInstall(dataDir),
  };
  const file = readMarkerFile(dataDir);
  if (file === null) {
    return empty;
  }
  const { marker, mtimeMs } = file;
  if (marker.state === "building") {
    if (Date.now() - mtimeMs > BUILDING_STALE_AFTER_MS) {
      return empty;
    }
    return { ...empty, state: "building", version: marker.version };
  }
  if (!existsSync(marker.stagedBuildPath)) {
    return empty;
  }
  return {
    ...empty,
    state: "ready",
    version: marker.version,
    builtAt: marker.builtAt ?? null,
    commit: marker.commit,
    baseCommit: marker.baseCommit,
    changelog: marker.changelog,
  };
}

interface PrivateBuildInstallerLaunchArgs {
  installerPath: string;
  platform: NodeJS.Platform;
  tempDir: string;
}

interface PrivateBuildInstallerLaunch {
  command: string;
  args: string[];
  logPath: string;
}

export function privateBuildInstallerLaunch(
  args: PrivateBuildInstallerLaunchArgs,
): PrivateBuildInstallerLaunch {
  if (args.platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        args.installerPath,
      ],
      logPath: join(args.tempDir, INSTALL_LOG_FILE_NAME),
    };
  }
  return {
    command: "zsh",
    args: [args.installerPath],
    logPath: `/tmp/${INSTALL_LOG_FILE_NAME}`,
  };
}

export async function startPrivateBuildInstall(
  dataDir: string,
  installId: string,
): Promise<void> {
  const file = readMarkerFile(dataDir);
  if (file === null || file.marker.state !== "ready") {
    throw new Error("No staged private build is ready to install");
  }
  if (!existsSync(file.marker.stagedBuildPath)) {
    throw new Error("Staged private build is missing");
  }
  if (!existsSync(file.marker.installerPath)) {
    throw new Error(
      `Private build installer is missing: ${file.marker.installerPath}`,
    );
  }
  const startedAt = Date.now();
  const install: PrivateBuildInstall = {
    id: installId,
    version: file.marker.version,
    phase: "starting",
    startedAt,
    updatedAt: startedAt,
    message: null,
  };
  writePrivateBuildInstall(dataDir, install);
  try {
    await launchPrivateBuildInstaller(file.marker.installerPath);
  } catch (error) {
    writePrivateBuildInstall(dataDir, {
      ...install,
      phase: "failed",
      updatedAt: Date.now(),
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  try {
    unlinkSync(markerPath(dataDir));
  } catch {}
}

async function launchPrivateBuildInstaller(
  installerPath: string,
): Promise<void> {
  const launch = privateBuildInstallerLaunch({
    installerPath,
    platform: process.platform,
    tempDir: tmpdir(),
  });
  const logFd = openSync(launch.logPath, "a");
  let child;
  try {
    child = spawn(launch.command, launch.args, {
      cwd: homedir(),
      detached: process.platform !== "win32",
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
  } finally {
    closeSync(logFd);
  }
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    if (process.platform === "win32") {
      child.once("exit", (code) => {
        if (code === 0) resolve();
        else
          reject(
            new Error(
              `Private build installer exited with code ${code}. See ${launch.logPath}`,
            ),
          );
      });
    } else {
      child.once("spawn", resolve);
    }
  });
  child.unref();
}
