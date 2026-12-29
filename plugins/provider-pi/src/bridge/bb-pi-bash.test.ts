import {
  execFile,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { Type } from "typebox";
import { BB_PI_BASH_SOURCE } from "./bb-pi-bash.js";

interface BashResult {
  content: { type: "text"; text: string }[];
  details: {
    fullOutputPath: string;
    terminalId: string;
    background?: boolean;
    exitCode?: number;
  };
}

interface BashTool {
  execute(
    id: string,
    args: { command: string; timeout?: number },
    signal: AbortSignal | undefined,
    onUpdate: ((result: BashResult) => void) | undefined,
    ctx: { cwd: string },
  ): Promise<BashResult>;
}

interface Terminal {
  child: ChildProcess;
  exited: Promise<void>;
  status: string;
  exitCode: number | null;
}

const bash =
  process.platform === "win32"
    ? join(
        process.env.ProgramFiles ?? "C:\\Program Files",
        "Git",
        "bin",
        "bash.exe",
      )
    : "/bin/bash";
const COMPLETION_FOREGROUND_MS = 15_000;
const COMPLETION_TEST_TIMEOUT_MS = COMPLETION_FOREGROUND_MS + 5_000;

let directory: string;
let tool: BashTool;
let quickTool: BashTool;
const terminals = new Map<string, Terminal>();

const createTool = new Function(
  "execBashCli",
  "mkdir",
  "mkdtemp",
  "open",
  "readFile",
  "writeFile",
  "joinBashPath",
  "bashTmpdir",
  "BashPiRuntime",
  "Type",
  BB_PI_BASH_SOURCE.replace(/^import .+;\n/gm, "").replace(
    "export function",
    "function",
  ) + "\nreturn createBackgroundBashTool;",
)(
  undefined,
  fs.mkdir,
  fs.mkdtemp,
  fs.open,
  fs.readFile,
  fs.writeFile,
  join,
  tmpdir,
  {
    getShellConfig: () => ({ shell: "/bin/bash", args: ["-c"] }),
    SettingsManager: {
      create: () => ({
        getShellPath: () => undefined,
        getShellCommandPrefix: () => undefined,
      }),
    },
  },
  Type,
) as (options: {
  runCli: (
    args: string[],
  ) => Promise<{ id: string; status: string; exitCode?: number | null }>;
  storageRoot: string;
  threadId: string;
  foregroundMs: number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  shell?: { shell: string; args: string[]; commandTransport?: string };
}) => BashTool;

async function runCli(args: string[]) {
  if (args[0] === "create") {
    const id = `term_${terminals.size}`;
    const argv = args.indexOf("--");
    const [program, programArgs] =
      argv >= 0
        ? [
            args[argv + 1] === "/bin/bash" ? bash : args[argv + 1]!,
            args.slice(argv + 2),
          ]
        : [bash, ["-c", args[args.indexOf("--command") + 1]!]];
    const child = spawn(program, programArgs, {
      detached: process.platform !== "win32",
      stdio: "ignore",
    });
    const terminal: Terminal = {
      child,
      exited: Promise.resolve(),
      status: "running",
      exitCode: null,
    };
    terminal.exited = new Promise((resolve) =>
      child.once("exit", (code) => {
        terminal.status = "exited";
        terminal.exitCode = code;
        resolve();
      }),
    );
    terminals.set(id, terminal);
    return { id, status: terminal.status };
  }
  const id = args[1]!;
  const terminal = terminals.get(id)!;
  if (args[0] === "close" && terminal.status === "running") {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(terminal.child.pid), "/T", "/F"]);
    } else {
      process.kill(-terminal.child.pid!, "SIGKILL");
    }
    await terminal.exited;
  }
  return { id, status: terminal.status, exitCode: terminal.exitCode };
}

beforeEach(async () => {
  directory = await fs.mkdtemp(join(tmpdir(), "bb-pi-bash-'quote-"));
  tool = createTool({
    runCli,
    storageRoot: directory,
    threadId: "thr_test",
    foregroundMs: 250,
    platform: "linux",
  });
  quickTool = createTool({
    runCli,
    storageRoot: directory,
    threadId: "thr_test",
    foregroundMs: COMPLETION_FOREGROUND_MS,
    platform: "linux",
  });
});

function bashPath(path: string): string {
  if (process.platform !== "win32") return path;
  return spawnSync(bash, ["-c", 'cygpath -u "$BB_TEST_PATH"'], {
    encoding: "utf8",
    env: { ...process.env, BB_TEST_PATH: path },
  }).stdout.trim();
}

afterEach(async () => {
  for (const [id] of terminals) await runCli(["close", id]);
  terminals.clear();
  await fs.rm(directory, { recursive: true, force: true });
});

it(
  "returns quick command output with the real exit status and preserves quoting and cwd",
  async () => {
    const result = await quickTool.execute(
      "call",
      { command: "pwd; printf '%s\\n' 'literal $(never-run) `never-run`' >&2" },
      undefined,
      undefined,
      { cwd: directory },
    );
    expect(result.content[0]!.text).toBe(
      `${bashPath(directory)}\nliteral $(never-run) \`never-run\`\n`,
    );
    expect(result.details.exitCode).toBe(0);
    expect(result.details.background).toBeUndefined();
  },
  COMPLETION_TEST_TIMEOUT_MS,
);

it(
  "passes the thread's shell variables into the managed terminal",
  async () => {
    const result = await createTool({
      runCli,
      storageRoot: directory,
      threadId: "thr_test",
      foregroundMs: COMPLETION_FOREGROUND_MS,
      platform: "linux",
      env: {
        PI_BB_SHELL_ENV_KEYS: "BB_THREAD_ID,BB_PROJECT_ID,BB_THREAD_STORAGE",
        BB_THREAD_ID: "thr_test",
        BB_PROJECT_ID: "proj_test",
        BB_THREAD_STORAGE: "/storage/it's here",
        BB_UNLISTED: "leaked",
      },
    }).execute(
      "call",
      {
        command:
          'printf "%s|%s|%s|%s" "$BB_THREAD_ID" "$BB_PROJECT_ID" "$BB_THREAD_STORAGE" "${BB_UNLISTED:-unset}"',
      },
      undefined,
      undefined,
      { cwd: directory },
    );
    expect(result.content[0]!.text).toBe(
      "thr_test|proj_test|/storage/it's here|unset",
    );
  },
  COMPLETION_TEST_TIMEOUT_MS,
);

it("returns control while a silent command keeps running and retains output after it exits", async () => {
  const result = await tool.execute(
    "call",
    { command: "sleep 0.6; printf 'finished\\n'" },
    undefined,
    undefined,
    { cwd: directory },
  );
  expect(result.details.background).toBe(true);
  const terminal = terminals.get(result.details.terminalId)!;
  expect(terminal.status).toBe("running");
  await terminal.exited;
  expect(await fs.readFile(result.details.fullOutputPath, "utf8")).toBe(
    "finished\n",
  );
  expect(terminals.size).toBe(1);
});

it("caps even a large requested foreground timeout without terminating the command", async () => {
  const result = await tool.execute(
    "call",
    { command: "sleep 20", timeout: 3600 },
    undefined,
    undefined,
    { cwd: directory },
  );
  expect(result.details.background).toBe(true);
  expect(terminals.get(result.details.terminalId)!.status).toBe("running");
});

it("stops a foreground command when the user interrupts but leaves a yielded command alive", async () => {
  const controller = new AbortController();
  const pending = tool.execute(
    "call",
    { command: "sleep 20" },
    controller.signal,
    undefined,
    { cwd: directory },
  );
  const timer = setTimeout(() => controller.abort(), 40);
  await expect(pending).rejects.toThrow("Command aborted");
  clearTimeout(timer);
  expect([...terminals.values()][0]!.status).toBe("exited");

  const backgroundController = new AbortController();
  const result = await tool.execute(
    "call2",
    { command: "sleep 20", timeout: 0 },
    backgroundController.signal,
    undefined,
    { cwd: directory },
  );
  backgroundController.abort();
  expect(terminals.get(result.details.terminalId)!.status).toBe("running");
});

it(
  "reports nonzero exit and stderr instead of treating command failure as success",
  async () => {
    await expect(
      quickTool.execute(
        "call",
        { command: "printf 'failed\\n' >&2; exit 7" },
        undefined,
        undefined,
        { cwd: directory },
      ),
    ).rejects.toThrow("failed\n\nCommand exited with code 7");
  },
  COMPLETION_TEST_TIMEOUT_MS,
);

it(
  "does not report a failed launch as a running background command",
  async () => {
    const launchTool = createTool({
      runCli: (args) =>
        args[0] === "show"
          ? Promise.resolve({ id: args[1]!, status: "running" })
          : runCli(args),
      storageRoot: directory,
      threadId: "thr_test",
      foregroundMs: COMPLETION_FOREGROUND_MS,
      platform: "linux",
    });
    await expect(
      launchTool.execute(
        "call",
        { command: "echo hello" },
        undefined,
        undefined,
        {
          cwd: join(directory, "missing"),
        },
      ),
    ).rejects.toThrow(/exited with code 1/);
  },
  COMPLETION_TEST_TIMEOUT_MS,
);

it(
  "bounds returned output while preserving the complete log",
  async () => {
    const result = await quickTool.execute(
      "call",
      { command: "head -c 100000 /dev/zero | tr '\\0' x" },
      undefined,
      undefined,
      { cwd: directory },
    );
    expect(result.content[0]!.text.length).toBeLessThan(52000);
    expect(result.content[0]!.text).toContain("Full output:");
    expect((await fs.stat(result.details.fullOutputPath)).size).toBe(100000);
  },
  COMPLETION_TEST_TIMEOUT_MS,
);

it.runIf(process.platform === "win32")(
  "runs commands in Git Bash with the thread's Windows PATH and Pi's env command transport",
  async () => {
    const windowsRoot = await fs.mkdtemp(join(tmpdir(), "bb pi windows-"));
    onTestFinished(() => fs.rm(windowsRoot, { recursive: true, force: true }));
    const result = await createTool({
      runCli,
      storageRoot: windowsRoot,
      threadId: "thr_test",
      foregroundMs: COMPLETION_FOREGROUND_MS,
      platform: "win32",
      shell: {
        shell: bash,
        args: ["-c", "echo Pi passes the command in PI_BASH_COMMAND"],
        commandTransport: "env",
      },
      env: {
        PI_BB_SHELL_ENV_KEYS: "PATH",
        PATH: `${windowsRoot};C:\\Windows\\System32`,
      },
    }).execute(
      "call",
      { command: `echo "it's \$((1+1))"; type -P sort; echo "\$PATH"` },
      undefined,
      undefined,
      { cwd: windowsRoot },
    );
    const [text, sort, path] = result.content[0]!.text.split("\n");
    expect(text).toBe("it's 2");
    expect(sort).toBe("/usr/bin/sort");
    expect(path).toContain(bashPath(windowsRoot));
    expect(path).toContain("/c/Windows/System32");
  },
  COMPLETION_TEST_TIMEOUT_MS,
);

it("runs the extensionless bb launcher from BB_CLI", async () => {
  const cli = join(directory, "bb");
  await fs.writeFile(
    cli,
    `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ id: "term_cli", status: process.argv.slice(2).join(" ") }));\n`,
  );
  await fs.chmod(cli, 0o755);
  const runTerminalCli = new Function(
    "execBashCli",
    BB_PI_BASH_SOURCE.replace(/^import .+;\n/gm, "").replace(
      "export function",
      "function",
    ) + "\nreturn runBashTerminalCli;",
  )(execFile) as (args: string[]) => Promise<{ id: string; status: string }>;
  const previous = process.env.BB_CLI;
  process.env.BB_CLI = cli;
  try {
    await expect(runTerminalCli(["show", "term_cli"])).resolves.toEqual({
      id: "term_cli",
      status: "terminal show --json term_cli",
    });
    await expect(
      runTerminalCli(["create", "--thread", "thr_1", "--", "bash", "run.bash"]),
    ).resolves.toEqual({
      id: "term_cli",
      status: "terminal create --json --thread thr_1 -- bash run.bash",
    });
  } finally {
    if (previous === undefined) delete process.env.BB_CLI;
    else process.env.BB_CLI = previous;
  }
});

it(
  "launches the command script with bash as arguments on Windows, where the terminal shell is PowerShell",
  async () => {
    const created: string[][] = [];
    const windowsRoot = await fs.mkdtemp(join(tmpdir(), "bb pi windows-"));
    const windowsTool = createTool({
      runCli: (args) => {
        if (args[0] === "create") created.push(args);
        return runCli(args);
      },
      storageRoot: windowsRoot,
      threadId: "thr_test",
      foregroundMs: COMPLETION_FOREGROUND_MS,
      platform: "win32",
    });
    try {
      const result = await windowsTool.execute(
        "call",
        { command: "echo windows-ok" },
        undefined,
        undefined,
        { cwd: directory },
      );
      expect(result.content[0]!.text.trim()).toBe("windows-ok");
      const args = created[0]!;
      expect(args).not.toContain("--command");
      expect(args.slice(args.indexOf("--") + 1, -1)).toEqual(["/bin/bash"]);
      expect(args.at(-1)).toMatch(/run\.bash$/);
    } finally {
      await fs.rm(windowsRoot, { recursive: true, force: true });
    }
  },
  COMPLETION_TEST_TIMEOUT_MS,
);
