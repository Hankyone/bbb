export const BB_PI_BASH_SOURCE = String.raw`
import { execFile as execBashCli } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, writeFile } from "node:fs/promises";
import { join as joinBashPath } from "node:path";
import { tmpdir as bashTmpdir } from "node:os";
import * as BashPiRuntime from "@earendil-works/pi-coding-agent";

const BASH_FOREGROUND_MS = 30_000;
const BASH_OUTPUT_BYTES = 50 * 1024;

function quoteBashArgument(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function exportBashVariable(key, value, platform) {
  // Git Bash only searches PATH in its own format, with its own tools first.
  return platform === "win32" && key.toUpperCase() === "PATH"
    ? "export PATH=/mingw64/bin:/usr/bin:\"$(cygpath -u -p -- " + quoteBashArgument(value) + ")\""
    : "export " + key + "=" + quoteBashArgument(value);
}

function bashCommandLine(shell, command) {
  // Pi asks for "env" where a Windows command line would garble the command.
  // This script already runs in that shell, so it needs no second one.
  return shell.commandTransport === "env"
    ? "(eval -- " + quoteBashArgument(command) + ")"
    : [shell.shell, ...shell.args, command].map(quoteBashArgument).join(" ");
}

function bbCliCommand(cli = process.env.BB_CLI || "bb", platform = process.platform, nodePath = process.execPath) {
  return platform === "win32" && !/\.[^\\/.]+$/.test(cli) && /[\\/]/.test(cli)
    ? [nodePath, [cli]]
    : [cli, []];
}

function runBashTerminalCli(args) {
  const [command, prefix] = bbCliCommand();
  const [action, ...rest] = args;
  return new Promise((resolve, reject) => {
    // --json goes first: "create" may end in "-- <program>", which takes the rest.
    execBashCli(command, [...prefix, "terminal", action, "--json", ...rest], {
      timeout: action === "create" ? 35_000 : 5_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message));
      try {
        const result = JSON.parse(stdout);
        if (!result || typeof result.id !== "string" || typeof result.status !== "string") {
          throw new Error("Invalid terminal response");
        }
        resolve(result);
      } catch (cause) {
        reject(cause);
      }
    });
  });
}

async function readBashOutput(path) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - BASH_OUTPUT_BYTES);
    const buffer = Buffer.alloc(Math.min(size, BASH_OUTPUT_BYTES));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    return {
      text: buffer.subarray(0, bytesRead).toString("utf8"),
      truncated: start > 0,
    };
  } finally {
    await file.close();
  }
}

function completedBashResult(output, exitCode, outputPath, terminalId) {
  const text = (output.text || "(no output)") +
    (output.truncated ? "\n[Output truncated. Full output: " + outputPath + "]" : "");
  if (exitCode !== 0) throw new Error(text + "\nCommand exited with code " + exitCode);
  return { content: [{ type: "text", text }], details: { fullOutputPath: outputPath, terminalId, exitCode } };
}

export function createBackgroundBashTool(options = {}) {
  const runCli = options.runCli ?? runBashTerminalCli;
  const foregroundMs = options.foregroundMs ?? BASH_FOREGROUND_MS;
  return {
    name: "bash",
    label: "bash",
    description: "Execute bash in a managed BB terminal. Returns stdout/stderr and exit status for quick commands. After at most 30 seconds, returns a running terminal ID and output file while the command continues. You get a message with the exit code and output when it finishes, even if your turn has ended. timeout limits foreground waiting in seconds; it never kills the command. Use bb terminal close to stop a background command.",
    promptSnippet: "Run shell commands with automatic background continuation after 30 seconds",
    promptGuidelines: [
      "A running terminal result is not command completion. Wait for its exit status before depending on its result.",
      "bb messages you when a background command finishes, so do other work or end your turn instead of polling it. Read its output file for progress. Do not launch the same command again while it is running.",
    ],
    parameters: Type.Object({
      command: Type.String({ minLength: 1, description: "Shell command to execute" }),
      timeout: Type.Optional(Type.Number({ minimum: 0, description: "Seconds to wait in the foreground, capped at 30. Zero backgrounds immediately. Does not terminate the command." })),
    }),
    async execute(toolCallId, { command, timeout }, signal, onUpdate, ctx) {
      if (timeout !== undefined && (!Number.isFinite(timeout) || timeout < 0)) {
        throw new Error("timeout must be a finite non-negative number of seconds");
      }
      if (signal?.aborted) throw new Error("Command aborted before starting");
      const threadId = options.threadId ?? process.env.BB_THREAD_ID;
      if (!threadId) throw new Error("A BB thread is required to run a managed command");
      const root = options.storageRoot ?? process.env.BB_THREAD_STORAGE ?? bashTmpdir();
      const commandsDir = joinBashPath(root, "command-output");
      await mkdir(commandsDir, { recursive: true, mode: 0o700 });
      const directory = await mkdtemp(joinBashPath(commandsDir, "bash-"));
      const outputPath = joinBashPath(directory, "output.log");
      const exitPath = joinBashPath(directory, "exit-code");
      const scriptPath = joinBashPath(directory, "run.bash");
      const settings = options.settings ?? BashPiRuntime.SettingsManager.create(ctx.cwd);
      const shell = options.shell ?? BashPiRuntime.getShellConfig(settings.getShellPath());
      const prefix = settings.getShellCommandPrefix();
      const platform = options.platform ?? process.platform;
      const env = options.env ?? process.env;
      const threadEnv = Object.fromEntries(
        (env.PI_BB_SHELL_ENV_KEYS ?? "").split(",").filter(Boolean).map((key) => [key, env[key]]),
      );
      const sessionEnv = {
        ...threadEnv,
        PI_SESSION_ID: ctx.sessionManager?.getSessionId?.(),
        PI_SESSION_FILE: ctx.sessionManager?.getSessionFile?.(),
        PI_PROVIDER: ctx.model?.provider,
        PI_MODEL: ctx.model?.id,
        PI_REASONING_LEVEL: ctx.thinkingLevel,
      };
      const script = [
        "set +e",
        ...Object.entries(sessionEnv).filter(([, value]) => typeof value === "string")
          .map(([key, value]) => exportBashVariable(key, value, platform)),
        "cd -- " + quoteBashArgument(ctx.cwd) + " || { bb_command_exit=$?; printf '%s\\n' \"$bb_command_exit\" > " +
          quoteBashArgument(exitPath) + "; exit \"$bb_command_exit\"; }",
        bashCommandLine(shell, prefix ? prefix + "\n" + command : command) + " < /dev/null 2>&1 | tee " + quoteBashArgument(outputPath),
        "bb_command_exit=" + "\u0024{PIPESTATUS[0]}",
        "printf '%s\\n' \"$bb_command_exit\" > " + quoteBashArgument(exitPath),
        "exit \"$bb_command_exit\"",
      ].join("\n");
      await writeFile(outputPath, "", { mode: 0o600 });
      await writeFile(scriptPath, script, { mode: 0o700 });
      const terminal = await runCli([
        "create", "--thread", threadId,
        "--title", command.replace(/\s+/g, " ").slice(0, 160),
        ...(platform === "win32"
          ? ["--", shell.shell, scriptPath]
          : ["--command", "exec /bin/bash " + quoteBashArgument(scriptPath)]),
      ]);
      const deadline = Date.now() + Math.min(foregroundMs, timeout === undefined ? foregroundMs : timeout * 1000);
      let completed = false;
      let lastOutput = "";
      try {
        await writeFile(joinBashPath(directory, "terminal-id"), terminal.id, { mode: 0o600 });
        while (true) {
          if (signal?.aborted) throw new Error("Command aborted");
          let exitCode = null;
          try {
            const saved = (await readFile(exitPath, "utf8")).trim();
            if (/^\d+$/.test(saved)) exitCode = Number(saved);
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
          const output = await readBashOutput(outputPath);
          if (exitCode !== null) {
            completed = true;
            return completedBashResult(output, exitCode, outputPath, terminal.id);
          }
          if (Date.now() >= deadline) {
            const current = await runCli(["show", terminal.id]);
            if (signal?.aborted) throw new Error("Command aborted");
            if (current.status === "exited" && typeof current.exitCode === "number") {
              completed = true;
              return completedBashResult(await readBashOutput(outputPath), current.exitCode, outputPath, terminal.id);
            }
            if (current.status === "exited" || current.status === "disconnected") {
              completed = true;
              throw new Error((output.text || "(no output)") + "\nTerminal " + terminal.id + " " + current.status +
                (typeof current.exitCode === "number" ? " with code " + current.exitCode : " without an exit status") +
                ". Full output: " + outputPath);
            }
            options.onBackground?.({ toolCallId, terminalId: terminal.id, command, outputPath, exitPath });
            return {
              content: [{ type: "text", text: (output.text ? output.text + "\n\n" : "") +
                "Command is still running in terminal " + terminal.id + ".\n" +
                "Output file: " + outputPath + "\n" +
                "You will get a message with its exit code and output when it finishes. Do not poll it.\n" +
                "Stop: bb terminal close " + terminal.id + "\n" +
                "Do not rerun this command while it is running." }],
              details: { fullOutputPath: outputPath, terminalId: terminal.id, background: true },
            };
          }
          if (output.text !== lastOutput) {
            lastOutput = output.text;
            onUpdate?.({ content: [{ type: "text", text: output.text }], details: { fullOutputPath: outputPath, terminalId: terminal.id } });
          }
          await new Promise((resolve) => setTimeout(resolve, Math.min(200, Math.max(0, deadline - Date.now()))));
        }
      } catch (error) {
        if (!completed && signal?.aborted) {
          try {
            await runCli(["close", terminal.id]);
          } catch (closeError) {
            throw new Error(String(error) + "; could not stop terminal " + terminal.id + ": " + String(closeError));
          }
        }
        throw new Error(String(error) + "\nTerminal: " + terminal.id + "\nOutput file: " + outputPath);
      }
    },
  };
}
`;
