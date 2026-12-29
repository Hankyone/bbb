import {
  hostToolchain,
  execHostFile,
  execPortableFile,
} from "@bb/process-utils";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  calculateExponentialBackoffDelay,
  hostProblemMessage,
} from "@bb/domain";
import {
  writeVerifiedFile,
  type VerifiedFileExpectation,
} from "@bb/file-transfer";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@bb/host-daemon-contract";
import type { HostDaemonLogger } from "./logger.js";
import { HOST_DAEMON_PREFLIGHT_FLAG } from "./preflight.js";
import { responseContent, type FetchFn } from "./server-client.js";
import type { ServerRouteTarget } from "./server-routes.js";

const execFileAsync = execHostFile;
export const SELF_UPDATE_INITIAL_RETRY_DELAY_MS = 5_000;
export const SELF_UPDATE_MAX_RETRY_DELAY_MS = 5 * 60 * 1000;
const ATTEMPT_FILE_NAME = "host-daemon-update-attempt.json";
const INSTALLED_ARTIFACT_DIGEST_FILE_NAME = "host-artifact.sha256";
const PACKAGE_CHECK_PREFIX_DIR_NAME = "host-update-check";
const PREFLIGHT_TIMEOUT_MS = 120_000;
const ARTIFACT_DIGEST_HEADER = "x-bb-artifact-sha256";
const ARTIFACT_DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const DOWNLOAD_DIR_NAME = "host-package-download";
const HOST_PACKAGE_MAX_BYTES = 1024 * 1024 * 1024;

interface UpdateVersion {
  protocolVersion: number;
  version: string;
}

interface UpdateAttempt {
  attemptedAt: number;
  attemptCount: number;
  protocolVersion: number;
  rejectedArtifactDigest: string | null;
  failureMessage: string | null;
}

type ProtocolSelfUpdateResult = "failed" | "skipped" | "updated";

export interface ProtocolSelfUpdater {
  handleProtocolMismatch(options?: {
    force?: boolean;
  }): Promise<ProtocolSelfUpdateResult>;
  readUpdateFailure(): Promise<string | null>;
}

interface ProtocolSelfUpdateInstaller {
  (tarballPath: string): Promise<void>;
}

interface ProtocolSelfUpdatePackageCheck {
  (tarballPath: string): Promise<void>;
}

export class HostPackageCheckError extends Error {}

interface SelfUpdateProcessRunner {
  (
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv },
  ): Promise<void>;
}

interface CreateProtocolSelfUpdaterOptions {
  dataDir: string;
  enabled: boolean;
  logger: HostDaemonLogger;
  downloadTarget: () => ServerRouteTarget | null;
  fetchFn?: FetchFn;
  installTarball?: ProtocolSelfUpdateInstaller;
  checkTarball?: ProtocolSelfUpdatePackageCheck;
  runProcess?: SelfUpdateProcessRunner;
  now?: () => number;
}

function parseUpdateVersion(value: unknown): UpdateVersion {
  if (
    value === null ||
    typeof value !== "object" ||
    !("version" in value) ||
    typeof value.version !== "string" ||
    !("protocolVersion" in value) ||
    !Number.isSafeInteger(value.protocolVersion) ||
    Number(value.protocolVersion) <= 0
  ) {
    throw new Error("Server returned an invalid install version response");
  }
  return {
    protocolVersion: Number(value.protocolVersion),
    version: value.version,
  };
}

async function readLastAttempt(path: string): Promise<UpdateAttempt | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "attemptedAt" in parsed &&
      typeof parsed.attemptedAt === "number" &&
      "attemptCount" in parsed &&
      typeof parsed.attemptCount === "number" &&
      Number.isSafeInteger(parsed.attemptCount) &&
      parsed.attemptCount > 0 &&
      "protocolVersion" in parsed &&
      typeof parsed.protocolVersion === "number" &&
      Number.isSafeInteger(parsed.protocolVersion) &&
      parsed.protocolVersion > 0
    ) {
      const rejectedArtifactDigest =
        "rejectedArtifactDigest" in parsed &&
        typeof parsed.rejectedArtifactDigest === "string" &&
        ARTIFACT_DIGEST_PATTERN.test(parsed.rejectedArtifactDigest)
          ? parsed.rejectedArtifactDigest
          : null;
      const failureMessage =
        "failureMessage" in parsed &&
        typeof parsed.failureMessage === "string" &&
        parsed.failureMessage !== ""
          ? parsed.failureMessage
          : null;
      return {
        attemptedAt: parsed.attemptedAt,
        attemptCount: parsed.attemptCount,
        protocolVersion: parsed.protocolVersion,
        rejectedArtifactDigest,
        failureMessage,
      };
    }
  } catch {}
  return null;
}

async function writeAttempt(
  path: string,
  attempt: UpdateAttempt,
): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(attempt)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, path);
}

async function readInstalledArtifactDigest(
  path: string,
): Promise<string | null> {
  try {
    const digest = (await readFile(path, "utf8")).trim();
    return ARTIFACT_DIGEST_PATTERN.test(digest) ? digest : null;
  } catch {
    return null;
  }
}

async function writeInstalledArtifactDigest(
  path: string,
  digest: string,
): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${digest}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

function parseContentLength(value: string | null): number | null {
  if (value === null || !/^[0-9]+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

async function packageDownload(response: Response): Promise<{
  body: AsyncIterable<Uint8Array>;
  digest: string;
  expected: VerifiedFileExpectation;
}> {
  try {
    if (!response.ok) {
      throw new Error(
        `Package download failed: ${response.status} ${response.statusText}`,
      );
    }
    const digest = response.headers.get(ARTIFACT_DIGEST_HEADER);
    if (digest === null || !ARTIFACT_DIGEST_PATTERN.test(digest)) {
      throw new Error(
        `Package download did not include a valid ${ARTIFACT_DIGEST_HEADER} header`,
      );
    }
    const sizeBytes = parseContentLength(
      response.headers.get("content-length"),
    );
    if (sizeBytes !== null && sizeBytes > HOST_PACKAGE_MAX_BYTES) {
      throw new Error(
        `Package download is ${sizeBytes} bytes, over the ${HOST_PACKAGE_MAX_BYTES}-byte limit`,
      );
    }
    return {
      body: responseContent(response),
      digest,
      expected: { maxBytes: HOST_PACKAGE_MAX_BYTES, sha256: digest, sizeBytes },
    };
  } catch (error) {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  }
}

const SELF_UPDATE_PROCESS_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export const defaultRunProcess: SelfUpdateProcessRunner = async (
  command,
  args,
  options,
) => {
  if (process.platform === "win32") {
    await execPortableFile(command, args, {
      cwd: process.cwd(),
      env: options.env,
      maxBuffer: SELF_UPDATE_PROCESS_MAX_BUFFER_BYTES,
    });
    return;
  }
  await execFileAsync(command, args, options);
};

const BB_APP_ALLOW_SCRIPTS_ARG =
  "--allow-scripts=better-sqlite3,node-pty,@parcel/watcher";

function startupErrorSummary(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return (
    lines.find((line) => /^[\w.]*Error\b/u.test(line)) ?? lines.at(-1) ?? ""
  );
}

async function runNpmGlobalInstall(
  args: string[],
  runProcess: SelfUpdateProcessRunner,
): Promise<void> {
  const npm = hostToolchain.npmCli("npm");
  const launch =
    npm === null
      ? hostToolchain.command("npm", args)
      : hostToolchain.command(npm.node, [npm.cli, ...args]);
  await runProcess(launch.command, launch.args, { env: launch.env });
}

function globalPackageRoot(prefix: string): string {
  return process.platform === "win32"
    ? join(prefix, "node_modules", "bb-app")
    : join(prefix, "lib", "node_modules", "bb-app");
}

export async function defaultCheckTarball(
  tarballPath: string,
  dataDir: string,
  runProcess: SelfUpdateProcessRunner,
): Promise<void> {
  const prefix = join(dataDir, PACKAGE_CHECK_PREFIX_DIR_NAME);
  await rm(prefix, { force: true, recursive: true });
  try {
    await runNpmGlobalInstall(
      [
        "install",
        "-g",
        BB_APP_ALLOW_SCRIPTS_ARG,
        "--prefix",
        prefix,
        tarballPath,
      ],
      runProcess,
    );
    const bundlePath = join(
      globalPackageRoot(prefix),
      "host-daemon",
      "dist",
      "daemon-bundle.mjs",
    );
    try {
      await execFileAsync(
        process.execPath,
        [bundlePath, HOST_DAEMON_PREFLIGHT_FLAG],
        { env: process.env, timeout: PREFLIGHT_TIMEOUT_MS },
      );
    } catch (error) {
      const summary =
        error !== null &&
        typeof error === "object" &&
        "stderr" in error &&
        typeof error.stderr === "string"
          ? startupErrorSummary(error.stderr)
          : "";
      throw new HostPackageCheckError(
        `The new bb host package could not start: ${
          summary === "" ? String(error) : summary
        }`,
      );
    }
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
}

export async function defaultInstallTarball(
  tarballPath: string,
  runProcess: SelfUpdateProcessRunner,
): Promise<void> {
  const rawConfiguredPrefix = process.env.BB_APP_NPM_PREFIX?.trim();
  const configuredPrefix =
    rawConfiguredPrefix === "" ? undefined : rawConfiguredPrefix;
  if (configuredPrefix !== undefined && !isAbsolute(configuredPrefix)) {
    throw new Error("BB_APP_NPM_PREFIX must be an absolute path");
  }
  const prefixArgs =
    configuredPrefix === undefined ? [] : ["--prefix", configuredPrefix];
  await runNpmGlobalInstall(
    ["install", "-g", BB_APP_ALLOW_SCRIPTS_ARG, ...prefixArgs, tarballPath],
    runProcess,
  );
}

export function createProtocolSelfUpdater(
  options: CreateProtocolSelfUpdaterOptions,
): ProtocolSelfUpdater {
  const fetchFn = options.fetchFn ?? fetch;
  const installTarball =
    options.installTarball ??
    ((tarballPath) =>
      defaultInstallTarball(
        tarballPath,
        options.runProcess ?? defaultRunProcess,
      ));
  const checkTarball =
    options.checkTarball ??
    ((tarballPath) =>
      defaultCheckTarball(
        tarballPath,
        options.dataDir,
        options.runProcess ?? defaultRunProcess,
      ));
  const now = options.now ?? Date.now;
  const attemptPath = join(options.dataDir, ATTEMPT_FILE_NAME);
  const installedArtifactDigestPath = join(
    options.dataDir,
    INSTALLED_ARTIFACT_DIGEST_FILE_NAME,
  );

  return {
    async handleProtocolMismatch(
      handleOptions: { force?: boolean } = {},
    ): Promise<ProtocolSelfUpdateResult> {
      if (!options.enabled) {
        options.logger.error(
          { daemonProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION },
          "Daemon auto-update is disabled; install the server's bb-app package manually.",
        );
        return "skipped";
      }
      const target = options.downloadTarget();
      if (target === null) {
        options.logger.error(
          {},
          "Refusing daemon auto-update over insecure transport; install the server's bb-app package manually. Keeping the current daemon running and retrying normally.",
        );
        return "failed";
      }

      try {
        const versionUrl = new URL("/install/version", target.url);
        const versionResponse = await fetchFn(versionUrl, {
          method: "GET",
          headers: target.headers,
        });
        if (!versionResponse.ok) {
          throw new Error(
            `Version check failed: ${versionResponse.status} ${versionResponse.statusText}`,
          );
        }
        const server = parseUpdateVersion(await versionResponse.json());
        if (server.protocolVersion <= HOST_DAEMON_PROTOCOL_VERSION) {
          options.logger.error(
            {
              daemonProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
              serverProtocolVersion: server.protocolVersion,
              serverVersion: server.version,
            },
            server.protocolVersion < HOST_DAEMON_PROTOCOL_VERSION
              ? "Server protocol is older than this daemon; refusing to downgrade."
              : "Protocol mismatch did not require an upgrade; refusing to reinstall.",
          );
          return "skipped";
        }

        await mkdir(options.dataDir, { recursive: true });
        const attemptedAt = now();
        const lastAttempt = await readLastAttempt(attemptPath);
        const previousAttempt =
          lastAttempt?.protocolVersion === server.protocolVersion
            ? lastAttempt
            : null;
        const delayMs =
          previousAttempt === null
            ? 0
            : calculateExponentialBackoffDelay({
                attempt: previousAttempt.attemptCount,
                baseDelayMs: SELF_UPDATE_INITIAL_RETRY_DELAY_MS,
                maxDelayMs: SELF_UPDATE_MAX_RETRY_DELAY_MS,
              });
        const retryAt =
          previousAttempt === null
            ? attemptedAt
            : previousAttempt.attemptedAt + delayMs;
        if (!handleOptions.force && attemptedAt < retryAt) {
          options.logger.warn(
            {
              attemptCount: previousAttempt?.attemptCount ?? 0,
              retryAt,
              retryDelayMs: delayMs,
              serverProtocolVersion: server.protocolVersion,
            },
            "Daemon self-update is backing off; keeping the current daemon running.",
          );
          return "skipped";
        }
        const attempt: UpdateAttempt = {
          attemptedAt,
          attemptCount:
            handleOptions.force || previousAttempt === null
              ? 1
              : previousAttempt.attemptCount + 1,
          protocolVersion: server.protocolVersion,
          rejectedArtifactDigest: handleOptions.force
            ? null
            : (previousAttempt?.rejectedArtifactDigest ?? null),
          failureMessage: handleOptions.force
            ? null
            : (previousAttempt?.failureMessage ?? null),
        };
        await writeAttempt(attemptPath, attempt);

        const downloadDir = join(options.dataDir, DOWNLOAD_DIR_NAME);
        await rm(downloadDir, { force: true, recursive: true });
        try {
          const tarballUrl = new URL("/install/bb-app.tgz", target.url);
          const installedDigest = await readInstalledArtifactDigest(
            installedArtifactDigestPath,
          );
          const response = await fetchFn(tarballUrl, {
            method: "GET",
            headers: {
              ...target.headers,
              ...(installedDigest === null
                ? {}
                : { "if-none-match": `"sha256-${installedDigest}"` }),
            },
          });
          if (response.status === 304 && installedDigest !== null) {
            options.logger.info(
              { artifactDigest: installedDigest },
              "The server-matched bb host artifact is already installed; restarting the daemon.",
            );
            return "updated";
          }
          const download = await packageDownload(response);
          if (download.digest === attempt.rejectedArtifactDigest) {
            await response.body?.cancel().catch(() => undefined);
            options.logger.warn(
              { artifactDigest: download.digest },
              "The server still offers the bb host package that failed its startup check; keeping the current daemon running until it offers a new one.",
            );
            return "failed";
          }
          await mkdir(downloadDir, { recursive: true });
          const partialPath = join(downloadDir, "bb-app.tgz.partial");
          const tarballPath = join(downloadDir, "bb-app.tgz");
          await writeVerifiedFile({
            destinationPath: partialPath,
            durable: false,
            expected: download.expected,
            label: "Host package",
            mode: { kind: "create", mode: 0o600 },
            source: download.body,
          });
          await rename(partialPath, tarballPath);
          try {
            await checkTarball(tarballPath);
          } catch (error) {
            if (error instanceof HostPackageCheckError) {
              attempt.rejectedArtifactDigest = download.digest;
            }
            throw error;
          }
          await installTarball(tarballPath);
          await writeInstalledArtifactDigest(
            installedArtifactDigestPath,
            download.digest,
          );
        } catch (error) {
          await writeAttempt(attemptPath, {
            ...attempt,
            failureMessage: hostProblemMessage(error),
          });
          throw error;
        } finally {
          await rm(downloadDir, { force: true, recursive: true });
        }

        options.logger.info(
          {
            daemonProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
            serverProtocolVersion: server.protocolVersion,
            serverVersion: server.version,
          },
          "Installed the server-matched bb host package; restarting the daemon.",
        );
        return "updated";
      } catch (error) {
        options.logger.error(
          { err: error },
          "Daemon self-update failed; keeping the current daemon running and retrying normally.",
        );
        return "failed";
      }
    },
    async readUpdateFailure(): Promise<string | null> {
      const attempt = await readLastAttempt(attemptPath);
      return attempt !== null &&
        attempt.protocolVersion > HOST_DAEMON_PROTOCOL_VERSION
        ? attempt.failureMessage
        : null;
    },
  };
}
