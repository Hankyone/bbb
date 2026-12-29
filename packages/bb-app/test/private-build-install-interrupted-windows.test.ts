import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi, type TestContext } from "vitest";
import {
  NEW,
  OLD,
  prepareRehearsal,
  readHistory,
  readInstallRecord,
  readLogs,
  scripts,
} from "./private-build-rehearsal.js";

const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const shell = existsSync(PWSH) ? PWSH : "powershell.exe";

const STEPS = `
$script:realLog = \${function:Write-BbLog}
$script:realMove = \${function:Move-BbUpdateDirectory}
function Write-BbLog([string]$Message) {
  & $script:realLog $Message
  $steps = Join-Path $PSScriptRoot 'steps.txt'
  $left = @(Get-Content -LiteralPath $steps)
  if ($left.Count -eq 0 -or $Message -notmatch $left[0].Substring(5)) { return }
  [IO.File]::WriteAllLines($steps, [string[]]@($left | Select-Object -Skip 1))
  if ($left[0].StartsWith('kill ')) { [Diagnostics.Process]::GetCurrentProcess().Kill() }
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'held'), '')
  while (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'held')) { Start-Sleep -Milliseconds 20 }
}
function Move-BbUpdateDirectory([string]$DataDir, [string]$Source, [string]$Destination) {
  & $script:realMove $DataDir $Source $Destination
  Write-BbLog "moved $(Split-Path -Leaf $Source) to $(Split-Path -Leaf $Destination)"
}
`;

async function interrupted(options: {
  role: "healthy" | "broken";
  steps: string[];
  onTestFinished: TestContext["onTestFinished"];
}) {
  const root = mkdtempSync(join(tmpdir(), "bb-install-scripts-"));
  options.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const copy = join(root, "customizations", "scripts", "windows");
  cpSync(scripts, copy, { recursive: true });
  appendFileSync(join(copy, "common.ps1"), STEPS);
  writeFileSync(join(copy, "steps.txt"), options.steps.join("\n"));
  const rehearsal = await prepareRehearsal({
    role: options.role,
    onTestFinished: options.onTestFinished,
    scripts: copy,
    rows: 4000,
  });
  const { dataDir, ports } = rehearsal;
  const launcher = join(dataDir, "start-bb-server.ps1");
  writeFileSync(launcher, "exit 9 # knows nothing about unfinished installs\n");

  const powerCut = async () => {
    await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${basename(dataDir)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { windowsHide: true },
    );
  };
  const healthy = async () => {
    try {
      const [server, daemon] = await Promise.all(
        [`${ports[0]}/health`, `${ports[1]}/status`].map(async (path) =>
          (await fetch(`http://127.0.0.1:${path}`)).json(),
        ),
      );
      return server.ok === true && daemon.connected === true;
    } catch {
      return false;
    }
  };
  const startTask = async () => {
    const child = spawn(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        launcher,
        "-DataDir",
        dataDir,
        "-ServerPort",
        String(ports[0]),
        "-HostDaemonPort",
        String(ports[1]),
      ],
      { stdio: "ignore", windowsHide: true },
    );
    const deadline = Date.now() + 45_000;
    while (child.exitCode === null && Date.now() < deadline) {
      if (!existsSync(join(dataDir, "private-build-unfinished.jsonl"))) {
        if (await healthy()) return "running";
      }
      await new Promise((done) => setTimeout(done, 50));
    }
    return child.exitCode;
  };
  return { ...rehearsal, copy, powerCut, startTask, healthy };
}

type Interrupted = Awaited<ReturnType<typeof interrupted>>;

function expectSettled(r: Interrupted, commit: string, phase: string) {
  expect(readFileSync(join(r.copy, "steps.txt"), "utf8").trim()).toBe("");
  const log = readLogs(r.dataDir);
  const history = readHistory(r.dataDir);
  const last = history.at(-1);
  expect(last?.event, log).toBe("start");
  expect(last?.commit, log).toBe(commit);
  expect(readInstallRecord(r.dataDir).phase, log).toBe(phase);
  const stopped = history.find((entry) => entry.event === "stop");
  if (stopped) expect(last?.state).toEqual(stopped.state);
  expect(last?.state).toMatchObject({ integrity: "ok", added: null });
  const left = readdirSync(r.dataDir).filter((name) =>
    /unfinished|task-disabled|\.tmp$/u.test(name),
  );
  expect(left).toEqual([]);
}

describe.skipIf(process.platform !== "win32")(
  "starting bb after an install that was cut short",
  { timeout: 120_000 },
  () => {
    it.concurrent.for([
      ["while the data is prepared", "healthy", "^saving the database,", OLD],
      ["before the stop", "healthy", "^stopping the", OLD],
      ["after the stop", "healthy", "^server stopped in", OLD],
      ["after the recovery point", "healthy", "^data backed up", OLD],
      ["before the swap", "healthy", "^swapping", OLD],
      ["with no package in place", "healthy", "^moved npm to", OLD],
      ["after the swap", "healthy", "^moved prefix-ready", OLD],
      ["before the restart", "healthy", "^starting the", OLD],
      ["before the plugin check", "healthy", "^checking private", OLD],
      ["once confirmed", "healthy", "^the new version is confirmed", NEW],
      ["during cleanup", "healthy", "^update screen released", NEW],
      ["before a rollback", "broken", "^restoring the previous", OLD],
      ["with only the data rolled back", "broken", "^restored the data", OLD],
      ["halfway the package rollback", "broken", "prefix-failed-", OLD],
      ["after a rollback", "broken", "^restored the previous bb-app", OLD],
    ] as const)("power cut %s", async ([, role, step, commit], context) => {
      const r = await interrupted({
        ...context,
        role,
        steps: [`kill ${step}`],
      });
      await once(r.install(), "exit");
      await r.powerCut();
      expect(await r.startTask(), readLogs(r.dataDir)).toBe("running");
      expectSettled(r, commit, commit === NEW ? "done" : "failed");
      await r.powerCut();
      const recovered = readLogs(r.dataDir);
      expect(await r.startTask()).toBe("running");
      expect(readLogs(r.dataDir)).toBe(recovered);
      expect(readHistory(r.dataDir).at(-1)?.commit).toBe(commit);
    });

    it.concurrent("rolls back a new version that never became healthy, once", async (context) => {
      const r = await interrupted({ ...context, role: "broken", steps: [] });
      const installer = r.install();
      await vi.waitUntil(() => readHistory(r.dataDir).at(-1)?.commit === NEW, {
        timeout: 60_000,
      });
      installer.kill();
      await r.powerCut();
      expect(await r.startTask()).toBe("running");
      expectSettled(r, OLD, "failed");
      expect(readInstallRecord(r.dataDir).message).toMatch(
        /cut short.*previous version again/u,
      );
    });

    it.concurrent.for(["^restored the data", "prefix-failed-"])(
      "starts over after a second power cut at %s",
      async (step, context) => {
        const r = await interrupted({
          ...context,
          role: "healthy",
          steps: ["kill ^checking private", `kill ${step}`],
        });
        await once(r.install(), "exit");
        await r.powerCut();
        expect(await r.startTask()).not.toBe("running");
        await r.powerCut();
        expect(await r.startTask()).toBe("running");
        expectSettled(r, OLD, "failed");
      },
    );

    it.concurrent("keeps a working new version when only the installer died", async (context) => {
      const r = await interrupted({
        ...context,
        role: "healthy",
        steps: ["kill ^checking private"],
      });
      await once(r.install(), "exit");
      expect(await r.startTask()).toBe("running");
      expectSettled(r, NEW, "done");
      expect(readHistory(r.dataDir)).toHaveLength(3);
    });

    it.concurrent("never rolls back a bb that someone got working by hand", async (context) => {
      const r = await interrupted({
        ...context,
        role: "healthy",
        steps: ["kill ^moved prefix-ready"],
      });
      await once(r.install(), "exit");
      spawn(
        process.execPath,
        [
          join(r.dataDir, "npm/node_modules/bb-app/dist/bb-app.js"),
          "start",
          "--data-dir",
          r.dataDir,
          "--server-port",
          String(r.ports[0]),
          "--host-daemon-port",
          String(r.ports[1]),
        ],
        { stdio: "ignore", windowsHide: true },
      );
      await vi.waitUntil(r.healthy, { timeout: 30_000 });
      expect(await r.startTask()).toBe("running");
      expectSettled(r, NEW, "done");
      expect(readHistory(r.dataDir)).toHaveLength(3);
    });

    it.concurrent("rolls back a broken new version when only the installer died", async (context) => {
      const r = await interrupted({ ...context, role: "broken", steps: [] });
      const installer = r.install();
      await vi.waitUntil(() => readHistory(r.dataDir).at(-1)?.commit === NEW, {
        timeout: 60_000,
      });
      installer.kill();
      expect(await r.startTask()).toBe("running");
      expectSettled(r, OLD, "failed");
    });

    it.concurrent.for([
      ["keeps the new version", "^checking private", NEW, /could not be read/u],
      ["puts the old package back", "^moved npm to", OLD, /previous version/u],
    ] as const)(
      "%s when the recovery point is damaged",
      async ([, step, commit, message], context) => {
        const r = await interrupted({
          ...context,
          role: "healthy",
          steps: [`kill ${step}`],
        });
        await once(r.install(), "exit");
        await r.powerCut();
        appendFileSync(join(r.dataDir, "backups/bb-data-recovery/bb.db"), "x");
        expect(await r.startTask(), readLogs(r.dataDir)).toBe("running");
        expectSettled(r, commit, "failed");
        expect(readInstallRecord(r.dataDir).message).toMatch(message);
      },
    );

    it.concurrent("does not start bb or recover while an install is at work", async (context) => {
      const steps = ["hold ^server stopped in", "hold ^moved npm to"];
      const r = await interrupted({ ...context, role: "healthy", steps });
      const installer = r.install();
      const exited = once(installer, "exit");
      const held = join(r.copy, "held");
      for (const _ of steps) {
        await vi.waitUntil(() => existsSync(held), { timeout: 60_000 });
        expect(await r.startTask()).toBe(0);
        expect(readHistory(r.dataDir)).toHaveLength(2);
        rmSync(held);
      }
      expect(await exited).toEqual([0, null]);
      expect(readLogs(r.dataDir)).not.toMatch(/cut short/u);
      expectSettled(r, NEW, "done");
    });
  },
);
