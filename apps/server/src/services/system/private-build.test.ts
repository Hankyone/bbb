import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  privateBuildInstallerLaunch,
  privateBuildUpdatePrompt,
  readPrivateBuildInstall,
  readPrivateBuildStatus,
  startPrivateBuildInstall,
} from "./private-build.js";

function makeDataDir(): string {
  return mkdtempSync(join(tmpdir(), "bb-private-build-test-"));
}

function writeMarker(dataDir: string, marker: Record<string, unknown>): void {
  writeFileSync(
    join(dataDir, "private-build.json"),
    JSON.stringify(marker),
    "utf8",
  );
}

function validMarker(dataDir: string): Record<string, unknown> {
  return {
    state: "ready",
    version: "0.41.0",
    repoRoot: dataDir,
    installerPath: join(dataDir, "installer.sh"),
    stagedBuildPath: join(dataDir, "staged.app"),
    builtAt: 1788480000000,
  };
}

describe("readPrivateBuildStatus", () => {
  it("reports none when no marker file exists", () => {
    expect(readPrivateBuildStatus(makeDataDir())).toEqual({
      state: "none",
      version: null,
      builtAt: null,
      commit: null,
      baseCommit: null,
      changelog: [],
      updateProjectId: null,
      install: null,
    });
  });

  it("reports none when the marker is not valid JSON", () => {
    const dataDir = makeDataDir();
    writeFileSync(join(dataDir, "private-build.json"), "not json", "utf8");
    expect(readPrivateBuildStatus(dataDir).state).toBe("none");
  });

  it("reports none when the marker fails schema validation", () => {
    const dataDir = makeDataDir();
    writeMarker(dataDir, { state: "ready" });
    expect(readPrivateBuildStatus(dataDir).state).toBe("none");
  });

  it("reports building while the marker is fresh", () => {
    const dataDir = makeDataDir();
    writeMarker(dataDir, { ...validMarker(dataDir), state: "building" });
    const status = readPrivateBuildStatus(dataDir);
    expect(status.state).toBe("building");
    expect(status.version).toBe("0.41.0");
  });

  it("reports none when a building marker is stale", () => {
    const dataDir = makeDataDir();
    writeMarker(dataDir, { ...validMarker(dataDir), state: "building" });
    const markerPath = join(dataDir, "private-build.json");
    const stale = new Date(Date.now() - 3 * 60 * 60 * 1000);
    utimesSync(markerPath, stale, stale);
    expect(readPrivateBuildStatus(dataDir).state).toBe("none");
  });

  it("reports none when the ready build is no longer staged on disk", () => {
    const dataDir = makeDataDir();
    writeMarker(dataDir, validMarker(dataDir));
    expect(readPrivateBuildStatus(dataDir).state).toBe("none");
  });

  it("reports ready when the staged app exists", () => {
    const dataDir = makeDataDir();
    writeMarker(dataDir, validMarker(dataDir));
    mkdirSync(join(dataDir, "staged.app"));
    expect(readPrivateBuildStatus(dataDir)).toEqual({
      state: "ready",
      version: "0.41.0",
      builtAt: 1788480000000,
      commit: null,
      baseCommit: null,
      changelog: [],
      updateProjectId: null,
      install: null,
    });
  });
});

describe("startPrivateBuildInstall", () => {
  it("runs the staged installer and consumes the marker after a successful launch", async () => {
    const dataDir = makeDataDir();
    const ranPath = join(dataDir, "installer-ran");
    const windows = process.platform === "win32";
    const installerPath = join(
      dataDir,
      windows ? "installer.ps1" : "installer.sh",
    );
    writeFileSync(
      installerPath,
      windows
        ? `[IO.File]::WriteAllText('${ranPath.replaceAll("'", "''")}', (Get-Location).Path)\n`
        : `print -n "$PWD" > '${ranPath}'\n`,
      "utf8",
    );
    writeMarker(dataDir, { ...validMarker(dataDir), installerPath });
    mkdirSync(join(dataDir, "staged.app"));

    await startPrivateBuildInstall(dataDir, "install-1");

    expect(existsSync(join(dataDir, "private-build.json"))).toBe(false);
    expect(readPrivateBuildStatus(dataDir).install).toMatchObject({
      id: "install-1",
      version: "0.41.0",
      phase: "starting",
      message: null,
    });
    await expect
      .poll(() => existsSync(ranPath), { timeout: 10_000 })
      .toBe(true);
    expect(readFileSync(ranPath, "utf8")).toBe(homedir());
  }, 15_000);

  it.skipIf(process.platform !== "win32")(
    "preserves the ready build and reports a failed Windows install request",
    async () => {
      const dataDir = makeDataDir();
      const installerPath = join(dataDir, "installer.ps1");
      writeFileSync(installerPath, "exit 7\n", "utf8");
      writeMarker(dataDir, { ...validMarker(dataDir), installerPath });
      mkdirSync(join(dataDir, "staged.app"));
      await expect(
        startPrivateBuildInstall(dataDir, "install-1"),
      ).rejects.toThrow("Private build installer exited with code 7");
      const status = readPrivateBuildStatus(dataDir);
      expect(status.state).toBe("ready");
      expect(status.install).toMatchObject({
        id: "install-1",
        phase: "failed",
        message: expect.stringContaining("exited with code 7"),
      });
    },
  );

  it("refuses to start when the staged build is gone", async () => {
    const dataDir = makeDataDir();
    writeFileSync(join(dataDir, "installer.sh"), "", "utf8");
    writeMarker(dataDir, validMarker(dataDir));
    await expect(
      startPrivateBuildInstall(dataDir, "install-1"),
    ).rejects.toThrow("Staged private build is missing");
    expect(existsSync(join(dataDir, "private-build.json"))).toBe(true);
  });
});

describe("readPrivateBuildInstall", () => {
  function writeInstall(dataDir: string, install: Record<string, unknown>) {
    writeFileSync(
      join(dataDir, "private-build-install.json"),
      `﻿${JSON.stringify(install)}`,
      "utf8",
    );
  }

  const install = {
    id: "install-1",
    version: "0.46.0",
    phase: "plugins",
    startedAt: 1_000,
    updatedAt: 60_000,
    message: null,
  };

  it("reads the progress the Windows installer writes", () => {
    const dataDir = makeDataDir();
    writeInstall(dataDir, install);
    expect(readPrivateBuildInstall(dataDir, 61_000)).toEqual(install);
  });

  it("forgets an install that stopped reporting progress", () => {
    const dataDir = makeDataDir();
    writeInstall(dataDir, install);
    expect(readPrivateBuildInstall(dataDir, 60_000 + 16 * 60_000)).toBeNull();
  });

  it("remembers a failed install for a day, for whoever opens bb later", () => {
    const dataDir = makeDataDir();
    const failed = { ...install, phase: "failed", message: "Cut short." };
    writeInstall(dataDir, failed);
    const hour = 60 * 60_000;
    expect(readPrivateBuildInstall(dataDir, 20 * hour)).toEqual(failed);
    expect(readPrivateBuildInstall(dataDir, 25 * hour)).toBeNull();
  });
});

describe("privateBuildInstallerLaunch", () => {
  it("runs the Windows installer with hidden, non-interactive PowerShell and a Windows log path", () => {
    const launch = privateBuildInstallerLaunch({
      installerPath:
        "C:\\Users\\me\\bb-build\\customizations\\scripts\\windows\\install-prepared-bb.ps1",
      platform: "win32",
      tempDir: "C:\\Users\\me\\AppData\\Local\\Temp",
    });
    expect(launch.command).toBe("powershell.exe");
    expect(launch.args).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-WindowStyle",
      "Hidden",
      "-File",
      "C:\\Users\\me\\bb-build\\customizations\\scripts\\windows\\install-prepared-bb.ps1",
    ]);
    expect(launch.logPath).toMatch(
      /^C:\\Users\\me\\AppData\\Local\\Temp[\\/]bb-morph-install\.log$/u,
    );
  });

  it("runs the macOS installer with zsh and logs to /tmp", () => {
    expect(
      privateBuildInstallerLaunch({
        installerPath: "/repo/customizations/scripts/install-prepared-bb.sh",
        platform: "darwin",
        tempDir: "/var/folders/x/T",
      }),
    ).toEqual({
      command: "zsh",
      args: ["/repo/customizations/scripts/install-prepared-bb.sh"],
      logPath: "/tmp/bb-morph-install.log",
    });
  });
});

describe("privateBuildUpdatePrompt", () => {
  it("points a Windows server's upgrade at the Windows staging script", () => {
    const prompt = privateBuildUpdatePrompt("0.46.0", "win32");
    expect(prompt).toContain(
      "bash customizations/scripts/prepare-upgrade.sh 0.46.0 --report",
    );
    expect(prompt).toContain(
      "customizations/scripts/windows/stage-server-build.ps1 -Full",
    );
    expect(prompt).not.toContain("morph");
    expect(prompt).toContain("ask me before you publish it");
  });

  it("keeps the signed morph flow for a macOS server", () => {
    const prompt = privateBuildUpdatePrompt("0.46.0", "darwin");
    expect(prompt).toContain("morph");
    expect(prompt).not.toContain("stage-server-build.ps1");
  });
});
