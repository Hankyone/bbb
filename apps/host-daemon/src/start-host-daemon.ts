import { hostToolchain } from "@bb/process-utils";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { loadHostDaemonStartConfig } from "@bb/config/host-daemon";
import {
  createHostWatcher,
  createSubprocessParcelWatcherBackend,
  setParcelWatcherBackend,
} from "@bb/host-watcher";
import { createLogger } from "@bb/logger";
import { hostProblemMessage, type HostUnavailableFeature } from "@bb/domain";
import { createHostDaemonApp } from "./app.js";
import {
  readHostAuthState,
  resolveServerUrl,
  writeHostAuthState,
} from "./auth-state.js";
import type { HostDaemon } from "./daemon.js";
import { startDaemonDirectLink, type DaemonDirectLink } from "./direct-link.js";
import { enrollDaemonHost } from "./enroll.js";
import { loadHostIdentity, persistHostId } from "./identity.js";
import { acquireDaemonLock } from "./lock.js";
import { resolveHostDaemonLocalApiConfig } from "./local-api-config.js";
import { PersistedHostAuthRejectedError } from "./persisted-auth-rejection.js";
import { ServerResponseError } from "./server-client.js";
import {
  prepareRuntimeShellEnv,
  resolvePowerShellExecutionPolicyDefault,
  ensureBbExecutable,
  resolveBbExecutablePathInDirectory,
  resolveLocalBbExecutablePath,
} from "./runtime-shell-env.js";
import type { HostDaemonLogger } from "./logger.js";
import {
  signedMachineProxyTarget,
  startMachineAuthProxy,
  type MachineAuthProxy,
} from "./machine-auth-proxy.js";
import { localAccessTokenSource } from "./local-access.js";
import {
  ServerRouteResolver,
  persistServerRoutes,
  readPersistedServerRoutes,
} from "./server-routes.js";

interface StartHostDaemonOptions {
  enrollKey?: string;
  hostId?: string;
  bbExecutableDirectory?: string;
  bridgeBundleDir?: string;
  serverHeaders?: Record<string, string>;
  autoUpdate?: boolean;
  supervised?: boolean;
}

export async function startHostDaemon(
  options: StartHostDaemonOptions = {},
): Promise<HostDaemon> {
  const resolvedConfig = loadHostDaemonStartConfig({});
  const dataDir = resolvedConfig.dataDir;
  const hostDaemonConfig = resolvedConfig.connectionConfig;
  let lockDiagnosticsLogger: HostDaemonLogger | null = null;
  let handleDaemonLockLost: () => void = () => process.exit(1);
  const releaseLock = await acquireDaemonLock(dataDir, {
    logger: {
      warn: (fields, message) => {
        if (lockDiagnosticsLogger) {
          lockDiagnosticsLogger.warn(fields, message);
        } else {
          console.warn(message, fields);
        }
      },
      error: (fields, message) => {
        if (lockDiagnosticsLogger) {
          lockDiagnosticsLogger.error(fields, message);
        } else {
          console.error(message, fields);
        }
      },
    },
    onLockLost: () => handleDaemonLockLost(),
  });

  let app: Awaited<ReturnType<typeof createHostDaemonApp>> | undefined;
  let machineAuthProxy: MachineAuthProxy | undefined;
  let directLink: DaemonDirectLink | undefined;
  try {
    const persistedAuth = await readHostAuthState(dataDir);
    const identity = await loadHostIdentity({
      dataDir,
      providedHostId: options.hostId,
    });
    const instanceId = randomUUID();
    const serverUrl = resolveServerUrl({
      providedServerUrl: hostDaemonConfig.BB_SERVER_URL,
    });
    if (!serverUrl) {
      throw new Error("Host daemon server URL is required");
    }

    if (persistedAuth && persistedAuth.hostId !== identity.hostId) {
      throw new Error(
        `Resolved host ID ${identity.hostId} does not match persisted auth state ${persistedAuth.hostId}`,
      );
    }

    const hostKey =
      persistedAuth?.hostKey ??
      (
        await enrollDaemonHost({
          hostId: identity.hostId,
          hostName: identity.hostName,
          serverUrl,
          serverHeaders: options.serverHeaders,
          token:
            options.enrollKey ??
            (() => {
              throw new Error(
                `Missing host bootstrap material. Provide BB_HOST_ENROLL_KEY or populate ${dataDir}/auth.json first.`,
              );
            })(),
        })
      ).hostKey;

    if (!persistedAuth) {
      await persistHostId({ dataDir, hostId: identity.hostId });
      await writeHostAuthState(dataDir, {
        hostId: identity.hostId,
        hostKey,
      });
    }

    const localApiConfig = resolveHostDaemonLocalApiConfig({
      hostDaemonPort: hostDaemonConfig.BB_HOST_DAEMON_PORT,
    });
    const bbExecutablePath =
      options.bbExecutableDirectory !== undefined
        ? resolveBbExecutablePathInDirectory(options.bbExecutableDirectory)
        : await resolveLocalBbExecutablePath();
    const bbExecutableDirectory = dirname(bbExecutablePath);
    const logger = createLogger({
      component: "host-daemon",
      base: { serverUrl },
      dataDir,
    });
    lockDiagnosticsLogger = logger;
    try {
      if (await ensureBbExecutable(bbExecutablePath)) {
        logger.warn(
          { bbExecutablePath },
          "Restored the executable permission on the bb CLI",
        );
      }
    } catch (error) {
      logger.warn(
        { err: error, bbExecutablePath },
        "Could not make the bb CLI executable",
      );
    }
    const unavailableFeatures: HostUnavailableFeature[] = [];
    if (options.serverHeaders !== undefined) {
      directLink = await startDaemonDirectLink({
        serverUrl,
        serverHeaders: options.serverHeaders,
        label: `${identity.hostName} machine`,
        logger,
      }).catch((error: unknown) => {
        logger.warn(
          { err: error },
          "The direct link is unavailable; this machine will use the relay",
        );
        unavailableFeatures.push({
          feature: "direct-link",
          reason: hostProblemMessage(error),
        });
        return undefined;
      });
    }
    const routes = new ServerRouteResolver({
      anchorUrl: serverUrl,
      anchorHeaders: options.serverHeaders ?? {},
      preferred:
        directLink === undefined
          ? null
          : { url: directLink.url, headers: directLink.headers },
      persisted: await readPersistedServerRoutes(dataDir, logger),
      persist: persistServerRoutes(dataDir),
      logger,
    });
    const localAccessToken = localAccessTokenSource(dataDir);
    const sharesServerDataDir = localAccessToken !== undefined;
    const proxyTarget = () =>
      signedMachineProxyTarget({
        hostKey,
        target: routes.active(),
        sharesServerDataDir,
      });
    if (
      options.serverHeaders !== undefined ||
      routes.candidates().length > 1 ||
      Object.keys(proxyTarget().headers).length > 0
    ) {
      machineAuthProxy = await startMachineAuthProxy({
        target: proxyTarget,
      });
    }
    setParcelWatcherBackend(
      createSubprocessParcelWatcherBackend({
        log: (level, message, fields) => {
          if (level === "error") {
            logger.error(fields ?? {}, message);
          } else if (level === "warn") {
            logger.warn(fields ?? {}, message);
          } else {
            logger.info(fields ?? {}, message);
          }
        },
      }),
    );
    const hostWatcher = createHostWatcher();
    const resolveRuntimeShellEnv = async () => {
      await hostToolchain.refresh();
      return prepareRuntimeShellEnv({
        dataDir,
        bbExecutableDirectory,
        bbExecutablePath,
        hostDaemonPort: localApiConfig.port,
        inheritedPath: hostToolchain.environment().PATH,
        powershellExecutionPolicy:
          await resolvePowerShellExecutionPolicyDefault(),
        serverUrl: machineAuthProxy?.serverUrl ?? serverUrl,
      });
    };
    const runtimeShellEnv = await resolveRuntimeShellEnv();
    const runtimeShellEnvResolvedAtMs = Date.now();
    app = await createHostDaemonApp({
      dataDir,
      routes,
      hostKey,
      unavailableFeatures,
      autoUpdate: options.autoUpdate,
      supervised: options.supervised,
      bridgeBundleDir: options.bridgeBundleDir,
      hostId: identity.hostId,
      hostName: identity.hostName,
      instanceId,
      appUrl:
        hostDaemonConfig.BB_APP_URL === ""
          ? undefined
          : hostDaemonConfig.BB_APP_URL,
      devAppPort: hostDaemonConfig.BB_DEV_APP_PORT,
      logger,
      releaseLock,
      localApiConfig,
      runtimeShellEnv,
      ...(localAccessToken ? { localAccessToken } : {}),
      runtimeShellEnvResolvedAtMs,
      resolveRuntimeShellEnv,
      hostWatcher,
      closeMachineAuthProxy: async () => {
        await machineAuthProxy?.close();
        await directLink?.close();
      },
      exitProcess: (code) => process.exit(code),
    });
    const startedApp = app;
    handleDaemonLockLost = () => {
      void startedApp.daemon
        .shutdown("daemon-lock-lost", 1)
        .catch(() => process.exit(1));
    };
    try {
      await app.daemon.start();
    } catch (error) {
      if (persistedAuth !== null && isHostKeyRejection(error)) {
        throw new PersistedHostAuthRejectedError(error);
      }
      throw error;
    }
    return app.daemon;
  } catch (error) {
    if (!app) {
      await machineAuthProxy?.close().catch(() => undefined);
      await directLink?.close().catch(() => undefined);
      await releaseLock().catch(() => undefined);
    }
    throw error;
  }
}

function isHostKeyRejection(error: unknown): error is ServerResponseError {
  return error instanceof ServerResponseError && error.status === 401;
}
