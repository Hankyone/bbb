import path from "node:path";

export type TerminalShellKind = "posix" | "powershell" | "cmd";

export type TerminalShellStart =
  | { mode: "shell" }
  | { mode: "command"; command: string }
  | { mode: "argv"; argv: readonly string[] };

interface ResolveWindowsTerminalShellArgs {
  env: NodeJS.ProcessEnv;
  fileExists: (filePath: string) => Promise<boolean>;
}

const WINDOWS_POWERSHELL_RELATIVE_PATH = path.win32.join(
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

function shellProgramName(shell: string): string {
  const basename = shell.includes("\\")
    ? path.win32.basename(shell)
    : path.posix.basename(shell);
  return basename.toLowerCase().replace(/\.exe$/u, "");
}

function isWindowsBash(shell: string): boolean {
  return shell.includes("\\") && shellProgramName(shell) === "bash";
}

export function terminalShellKind(shell: string): TerminalShellKind {
  const programName = shellProgramName(shell);
  if (programName === "pwsh" || programName === "powershell") {
    return "powershell";
  }
  if (programName === "cmd") {
    return "cmd";
  }
  return "posix";
}

const POWERSHELL_EXIT_CODE_SUFFIX =
  "\nif (-not $?) { if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 1 }";

function quotePosixArgument(value: string): string {
  if (value.length === 0) return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(value)) return value;
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function quotePowerShellArgument(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201a\u201b]/gu, "$&$&")}'`;
}

function quoteCmdArgument(value: string): string {
  if (/^[A-Za-z0-9_@+=:,.\\/-]+$/u.test(value)) return value;
  return `"${value.replaceAll('"', '""')}"`;
}

export function terminalStartCommandText(
  kind: TerminalShellKind,
  start: Exclude<TerminalShellStart, { mode: "shell" }>,
): string {
  if (start.mode === "command") {
    return start.command;
  }
  switch (kind) {
    case "powershell":
      return `& ${start.argv.map(quotePowerShellArgument).join(" ")}`;
    case "cmd":
      return start.argv.map(quoteCmdArgument).join(" ");
    case "posix":
      return start.argv.map(quotePosixArgument).join(" ");
  }
}

export function terminalShellArgs(args: {
  shell: string;
  start: TerminalShellStart;
}): string[] {
  const kind = terminalShellKind(args.shell);
  if (args.start.mode === "shell") {
    switch (kind) {
      case "powershell":
        return ["-NoLogo"];
      case "cmd":
        return [];
      case "posix":
        return isWindowsBash(args.shell) ? ["--login", "-i"] : ["-l"];
    }
  }
  const commandText = terminalStartCommandText(kind, args.start);
  switch (kind) {
    case "powershell":
      return [
        "-NoLogo",
        "-Command",
        `${commandText}${POWERSHELL_EXIT_CODE_SUFFIX}`,
      ];
    case "cmd":
      return ["/d", "/s", "/c", commandText];
    case "posix":
      return ["-lc", commandText];
  }
}

export function terminalShellTitle(shell: string): string {
  const basename = shell.includes("\\")
    ? path.win32.basename(shell)
    : path.posix.basename(shell);
  return basename.replace(/\.exe$/iu, "") || "Terminal";
}

function searchPathDirectories(env: NodeJS.ProcessEnv): string[] {
  const searchPath = env.PATH ?? env.Path ?? "";
  return searchPath
    .split(path.win32.delimiter)
    .filter((directory) => directory.length > 0);
}

async function findGitBash(
  args: ResolveWindowsTerminalShellArgs,
): Promise<string | undefined> {
  const gitRoots: string[] = [];
  for (const directory of searchPathDirectories(args.env)) {
    if (await args.fileExists(path.win32.join(directory, "git.exe"))) {
      const parent = path.win32.dirname(directory);
      gitRoots.push(parent, path.win32.dirname(parent));
    }
  }
  const localPrograms =
    args.env.LOCALAPPDATA === undefined
      ? undefined
      : path.win32.join(args.env.LOCALAPPDATA, "Programs");
  for (const base of [
    args.env.ProgramFiles,
    args.env.ProgramW6432,
    localPrograms,
  ]) {
    if (base !== undefined && base.length > 0) {
      gitRoots.push(path.win32.join(base, "Git"));
    }
  }
  for (const root of gitRoots) {
    const candidate = path.win32.join(root, "bin", "bash.exe");
    if (await args.fileExists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export async function resolveWindowsTerminalShell(
  args: ResolveWindowsTerminalShellArgs,
): Promise<string> {
  const gitBash = await findGitBash(args);
  if (gitBash !== undefined) {
    return gitBash;
  }
  for (const directory of searchPathDirectories(args.env)) {
    const candidate = path.win32.join(directory, "pwsh.exe");
    if (await args.fileExists(candidate)) {
      return candidate;
    }
  }
  const systemRoot = args.env.SystemRoot ?? args.env.SYSTEMROOT;
  if (systemRoot !== undefined && systemRoot.length > 0) {
    const windowsPowerShell = path.win32.join(
      systemRoot,
      WINDOWS_POWERSHELL_RELATIVE_PATH,
    );
    if (await args.fileExists(windowsPowerShell)) {
      return windowsPowerShell;
    }
  }
  const commandInterpreter = args.env.ComSpec ?? args.env.COMSPEC;
  return commandInterpreter !== undefined && commandInterpreter.length > 0
    ? commandInterpreter
    : "cmd.exe";
}
