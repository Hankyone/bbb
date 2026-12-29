import { randomBytes } from "node:crypto";
import {
  DirectLinkClient,
  loadDirectLinkRuntime,
  startDirectLinkProxy,
} from "@bb/direct-link";
import type { HostDaemonLogger } from "./logger.js";

const ACCESS_HEADER = "x-bb-direct-link-key";
const FIRST_LINK_WAIT_MS = 5_000;

export interface DaemonDirectLink {
  url: string;
  headers: Record<string, string>;
  close(): Promise<void>;
}

export async function startDaemonDirectLink(args: {
  serverUrl: string;
  serverHeaders: Record<string, string>;
  label: string;
  logger: HostDaemonLogger;
}): Promise<DaemonDirectLink> {
  await loadDirectLinkRuntime();
  const log = {
    info: (message: string) => args.logger.info({}, message),
    warn: (message: string) => args.logger.warn({}, message),
  };
  const relayHeaders = async () => args.serverHeaders;
  const client = new DirectLinkClient({
    relayUrl: args.serverUrl,
    label: args.label,
    appOrigin: null,
    relayHeaders,
    log,
  });
  const accessKey = randomBytes(24).toString("base64url");
  const proxy = await startDirectLinkProxy({
    client,
    relayUrl: args.serverUrl,
    relayHeaders,
    accessKey: { header: ACCESS_HEADER, value: accessKey },
    allowedOrigin: null,
    migrateRelaySocket: () => false,
    log,
  });
  client.start();
  await client.waitForSettled(FIRST_LINK_WAIT_MS);
  return {
    url: proxy.url,
    headers: { ...args.serverHeaders, [ACCESS_HEADER]: accessKey },
    async close() {
      client.stop();
      await proxy.close();
    },
  };
}
