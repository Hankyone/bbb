import { randomBytes } from "node:crypto";
import type { OnBeforeRequestListenerDetails, Session } from "electron";
import {
  DirectLinkClient,
  startDirectLinkProxy,
  type DirectLinkProxy,
} from "@bb/direct-link";
import type { DirectLinkAddressStore } from "./direct-link-address.js";
import {
  localFileSourceFor,
  type LocalMachineChannel,
} from "./local-file-channel.js";

const REALTIME_PATH = "/ws";
const SERVER_API_PATH = "/api/";
const REDIRECTED_RESOURCE_TYPES = new Set(["image", "media", "object"]);
const REDIRECTED_METHODS = new Set(["GET", "HEAD"]);

export function directLinkMediaRedirectUrl(args: {
  url: string;
  method: string;
  resourceType: string;
  serverOrigin: string;
  proxyUrl: string;
}): string | null {
  if (
    !REDIRECTED_RESOURCE_TYPES.has(args.resourceType) ||
    !REDIRECTED_METHODS.has(args.method.toUpperCase())
  ) {
    return null;
  }
  let target: URL;
  try {
    target = new URL(args.url);
  } catch {
    return null;
  }
  if (
    target.origin !== args.serverOrigin ||
    !target.pathname.startsWith(SERVER_API_PATH)
  ) {
    return null;
  }
  return `${args.proxyUrl}${target.pathname}${target.search}`;
}

interface DesktopDirectLinkLogger {
  info(message: string): void;
  warn(message: string): void;
}

export class DesktopDirectLink {
  private readonly client: DirectLinkClient;
  private readonly origin: string;
  private proxy: DirectLinkProxy | null = null;
  private stopped = false;

  constructor(
    private readonly options: {
      serverUrl: string;
      session: Session;
      addresses: DirectLinkAddressStore;
      localMachine: () => LocalMachineChannel | null;
      log: DesktopDirectLinkLogger;
    },
  ) {
    this.origin = new URL(options.serverUrl).origin;
    this.client = new DirectLinkClient({
      relayUrl: options.serverUrl,
      label: `${process.platform === "darwin" ? "Mac" : "Desktop"} app`,
      appOrigin: this.origin,
      relayHeaders: () => this.relayHeaders(),
      log: options.log,
    });
  }

  get serverUrl(): string {
    return this.options.serverUrl;
  }

  async start(): Promise<void> {
    const saved = await this.options.addresses.read(this.origin);
    const pathPrefix =
      saved?.pathPrefix ?? `/${randomBytes(24).toString("base64url")}`;
    const proxy = await startDirectLinkProxy({
      client: this.client,
      relayUrl: this.options.serverUrl,
      relayHeaders: () => this.relayHeaders(),
      accessKey: { pathPrefix },
      ...(saved === null ? {} : { preferredPort: saved.port }),
      allowedOrigin: this.origin,
      localFiles: () =>
        localFileSourceFor(this.options.localMachine(), this.origin),
      migrateRelaySocket: (path) =>
        path === REALTIME_PATH || path.startsWith(`${REALTIME_PATH}?`),
      log: this.options.log,
    });
    if (this.stopped) {
      await proxy.close();
      return;
    }
    this.proxy = proxy;
    this.options.session.webRequest.onBeforeRequest(
      { urls: [`${this.origin}${SERVER_API_PATH}*`] },
      (details, callback) => {
        const redirectURL = this.mediaRedirectUrl(details);
        callback(redirectURL === null ? {} : { redirectURL });
      },
    );
    this.client.start();
    const port = Number(new URL(proxy.url).port);
    if (saved?.port !== port) {
      await this.options.addresses
        .write(this.origin, { pathPrefix, port })
        .catch((error: unknown) =>
          this.options.log.warn(
            `[desktop] Could not keep the direct link address: ${String(error)}`,
          ),
        );
    }
  }

  private mediaRedirectUrl(
    details: OnBeforeRequestListenerDetails,
  ): string | null {
    if (this.proxy === null) return null;
    return directLinkMediaRedirectUrl({
      url: details.url,
      method: details.method,
      resourceType: details.resourceType,
      serverOrigin: this.origin,
      proxyUrl: this.proxy.url,
    });
  }

  baseUrlFor(frameUrl: string, isMainFrame: boolean): string | null {
    if (this.proxy === null || !isMainFrame) return null;
    try {
      return new URL(frameUrl).origin === this.origin ? this.proxy.url : null;
    } catch {
      return null;
    }
  }

  reconnectNow(): void {
    this.client.reconnectNow();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.proxy !== null) {
      this.options.session.webRequest.onBeforeRequest(null);
    }
    this.client.stop();
    await this.proxy?.close();
    this.proxy = null;
  }

  private async relayHeaders(): Promise<Record<string, string>> {
    const cookies = await this.options.session.cookies.get({
      url: this.options.serverUrl,
    });
    const headers: Record<string, string> = { origin: this.origin };
    if (cookies.length > 0) {
      headers.cookie = cookies
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join("; ");
    }
    return headers;
  }
}
