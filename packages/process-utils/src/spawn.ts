import type { ChildProcess, StdioOptions } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { spawnHostProcess } from "./host-process.js";
import { hostToolchain } from "./host-toolchain.js";

interface PortableSpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  detached?: boolean;
  env?: NodeJS.ProcessEnv;
  stdio?: StdioOptions;
}

export type PortableChildProcess = ChildProcess;

interface PortablePipedSpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  detached?: boolean;
  env?: NodeJS.ProcessEnv;
}

interface PortablePipedChildProcess extends PortableChildProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
}

interface PortableOutputChildProcess extends PortableChildProcess {
  stdin: null;
  stdout: Readable;
  stderr: Readable;
}

const NPM_CMD_SHIM_SCRIPT = /"%~?dp0%?\\([^"]+\.[cm]?js)"\s+%\*/u;

export function npmCmdShimScript(shim: string): string | null {
  return NPM_CMD_SHIM_SCRIPT.exec(shim)?.[1] ?? null;
}

function resolveNodeShimLaunch(
  request: PortableSpawnRequest,
): { command: string; args: string[] } | null {
  const cwd = request.cwd ?? process.cwd();
  const env = request.env ?? process.env;
  const shimPath = hostToolchain.resolve(request.command, { cwd, env });
  if (shimPath === null || extname(shimPath).toLowerCase() !== ".cmd") {
    return null;
  }
  let script: string | null;
  try {
    script = npmCmdShimScript(readFileSync(shimPath, "utf8"));
  } catch {
    return null;
  }
  if (script === null) return null;
  const shimDirectory = dirname(shimPath);
  const bundledNode = join(shimDirectory, "node.exe");
  const node = existsSync(bundledNode)
    ? bundledNode
    : hostToolchain.resolve("node", { cwd, env });
  if (node === null) return null;
  return {
    command: node,
    args: [join(shimDirectory, script), ...request.args],
  };
}

export function spawnPortableProcess(
  request: PortableSpawnRequest,
): PortableChildProcess {
  const extraDescriptors =
    Array.isArray(request.stdio) && request.stdio.length > 3;
  const launch =
    (process.platform === "win32" && extraDescriptors
      ? resolveNodeShimLaunch(request)
      : null) ?? request;
  return spawnHostProcess(launch.command, launch.args, {
    cwd: request.cwd,
    detached: request.detached,
    env: request.env,
    stdio: request.stdio,
  });
}

function assertPortablePipedProcess(
  child: PortableChildProcess,
): asserts child is PortablePipedChildProcess {
  if (!child.stdin || !child.stdout || !child.stderr) {
    throw new Error("Portable child process did not attach piped stdio");
  }
}

function assertPortableOutputProcess(
  child: PortableChildProcess,
): asserts child is PortableOutputChildProcess {
  if (child.stdin || !child.stdout || !child.stderr) {
    throw new Error("Portable child process did not attach output-only stdio");
  }
}

export function spawnPortablePipedProcess(
  request: PortablePipedSpawnRequest,
): PortablePipedChildProcess {
  const child = spawnPortableProcess({
    ...request,
    stdio: ["pipe", "pipe", "pipe"],
  });
  assertPortablePipedProcess(child);
  return child;
}

export function spawnPortableOutputProcess(
  request: PortablePipedSpawnRequest,
): PortableOutputChildProcess {
  const child = spawnPortableProcess({
    ...request,
    stdio: ["ignore", "pipe", "pipe"],
  });
  assertPortableOutputProcess(child);
  return child;
}
