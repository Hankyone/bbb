import {
  createServer,
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex, Readable } from "node:stream";
import { LOCAL_FILE_READER_HEADER } from "@bb/server-contract";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { originTargetUrl, safeCloseCode } from "@bb/tunnel-client";
import { isOriginFormPath, type HeaderPair } from "@bb/tunnel-contract";
import type { DirectLinkClient, DirectLinkLogger } from "./client.js";
import {
  isLocalFileGrant,
  offerLocalFile,
  readLocalFileGrant,
  type LocalFileOffer,
  type LocalFileSource,
} from "./local-files.js";
import type { MuxClient, MuxWebSocket } from "./mux-client.js";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "host",
  "content-length",
]);
const BRIDGE_ONLY_HEADERS = new Set([LOCAL_FILE_READER_HEADER]);
const WEBSOCKET_HANDSHAKE_HEADERS = new Set([
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
]);
const MIGRATE_CLOSE_CODE = 1012;
const MIGRATE_DELAY_MS = 3_000;
const SETTLE_WAIT_MS = 3_000;
const MAX_DOWNSTREAM_BUFFER_BYTES = 16 * 1024 * 1024;
const SHUTDOWN_DEADLINE_MS = 2_000;
const CORS_ALLOWED_METHODS = "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS";

export interface DirectLinkProxyOptions {
  client: DirectLinkClient;
  relayUrl: string;
  relayHeaders: () => Promise<Record<string, string>>;
  accessKey: { header: string; value: string } | { pathPrefix: string };
  allowedOrigin: string | null;
  preferredPort?: number;
  localFiles?: () => LocalFileSource | null;
  migrateRelaySocket: (path: string) => boolean;
  log: DirectLinkLogger;
}

interface UpstreamResponse {
  status: number;
  headers: OutgoingHttpHeaders;
  body: Readable;
}

export interface DirectLinkProxy {
  url: string;
  close(): Promise<void>;
}

function requestHeaderPairs(
  request: IncomingMessage,
  accessHeader: string | null,
  websocket: boolean,
): HeaderPair[] {
  const pairs: HeaderPair[] = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index]!;
    const value = request.rawHeaders[index + 1]!;
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === accessHeader) continue;
    if (BRIDGE_ONLY_HEADERS.has(lower)) continue;
    if (websocket && WEBSOCKET_HANDSHAKE_HEADERS.has(lower)) continue;
    pairs.push([name, value]);
  }
  return pairs;
}

function responseHeaders(pairs: HeaderPair[]): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of pairs) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) && lower !== "content-length") continue;
    const existing = headers[lower];
    if (existing === undefined) headers[lower] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else headers[lower] = [String(existing), value];
  }
  return headers;
}

function withBridgeCors(
  headers: OutgoingHttpHeaders,
  allowedOrigin: string | null,
): OutgoingHttpHeaders {
  if (allowedOrigin === null) return headers;
  const result: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (
      value !== undefined &&
      !name.toLowerCase().startsWith("access-control-")
    ) {
      result[name] = value;
    }
  }
  result["access-control-allow-origin"] = allowedOrigin;
  result["access-control-expose-headers"] = "*";
  const vary = result.vary;
  result.vary = vary === undefined ? "Origin" : `${String(vary)}, Origin`;
  return result;
}

function isOriginlessRead(request: IncomingMessage): boolean {
  return (
    request.headers.origin === undefined &&
    request.headers.upgrade === undefined &&
    (request.method === "GET" || request.method === "HEAD")
  );
}

function isLoopbackHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function rawDataBytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

function requestedProtocols(request: IncomingMessage): string[] {
  return (
    request.headers["sec-websocket-protocol"]
      ?.split(",")
      .map((value) => value.trim())
      .filter(Boolean) ?? []
  );
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
}

function forwardToClient(
  downstream: WebSocket,
  data: Buffer,
  isBinary: boolean,
): void {
  if (downstream.bufferedAmount > MAX_DOWNSTREAM_BUFFER_BYTES) {
    downstream.close(1009, "client is not reading");
    return;
  }
  downstream.send(data, { binary: isBinary });
}

export async function startDirectLinkProxy(
  options: DirectLinkProxyOptions,
): Promise<DirectLinkProxy> {
  const { client, log } = options;
  const relayBase = new URL(options.relayUrl);
  const accessHeader =
    "header" in options.accessKey
      ? options.accessKey.header.toLowerCase()
      : null;
  const pathPrefix =
    "pathPrefix" in options.accessKey ? options.accessKey.pathPrefix : "";
  const relaySockets = new Map<WebSocket, string>();
  const upstreamRequests = new Set<ClientRequest>();
  const upstreamSockets = new Set<WebSocket>();
  const selectedProtocols = new WeakMap<IncomingMessage, string | null>();
  const sockets = new WebSocketServer({
    noServer: true,
    handleProtocols: (_protocols, request) =>
      selectedProtocols.get(request) ?? false,
  });
  let port = 0;
  let closing = false;
  let migrateTimer: ReturnType<typeof setTimeout> | null = null;

  const authorize = (request: IncomingMessage): string | null => {
    if (closing || !isLoopbackHost(request.headers.host, port)) return null;
    if (accessHeader !== null) {
      const presented = request.headers[accessHeader];
      if (
        !("header" in options.accessKey) ||
        presented !== options.accessKey.value
      ) {
        return null;
      }
    }
    if (
      options.allowedOrigin !== null &&
      request.headers.origin !== options.allowedOrigin &&
      !isOriginlessRead(request)
    ) {
      return null;
    }
    let path = request.url ?? "/";
    if (pathPrefix !== "") {
      if (path !== pathPrefix && !path.startsWith(`${pathPrefix}/`)) {
        return null;
      }
      path = path.slice(pathPrefix.length) || "/";
    }
    return isOriginFormPath(path) ? path : null;
  };

  const settledMux = async () => {
    await client.waitForSettled(SETTLE_WAIT_MS);
    return client.mux;
  };

  const relayHttp = async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ) => {
    const target = originTargetUrl(relayBase.origin, path);
    const headers: OutgoingHttpHeaders = {};
    for (const [name, value] of requestHeaderPairs(
      request,
      accessHeader,
      false,
    )) {
      headers[name] = value;
    }
    if (request.headers["content-length"] !== undefined) {
      headers["content-length"] = request.headers["content-length"];
    }
    Object.assign(headers, await options.relayHeaders());
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const upstream = send(target, { method: request.method, headers });
    upstreamRequests.add(upstream);
    upstream.on("close", () => upstreamRequests.delete(upstream));
    upstream.on("response", (upstreamResponse) => {
      response.writeHead(
        upstreamResponse.statusCode ?? 502,
        withBridgeCors(upstreamResponse.headers, options.allowedOrigin),
      );
      upstreamResponse.on("error", () => response.destroy());
      upstreamResponse.on("aborted", () => response.destroy());
      upstreamResponse.pipe(response);
    });
    upstream.on("error", (error) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(502, { "content-type": "text/plain" });
      response.end(`bb direct link: relay request failed: ${error.message}`);
    });
    response.on("close", () => {
      if (!response.writableFinished) upstream.destroy();
    });
    request.pipe(upstream);
  };

  const relayGet = async (
    path: string,
    headerPairs: HeaderPair[],
    signal: AbortSignal,
  ): Promise<UpstreamResponse> => {
    const target = originTargetUrl(relayBase.origin, path);
    const headers = {
      ...Object.fromEntries(headerPairs),
      ...(await options.relayHeaders()),
    };
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const upstream = send(target, { method: "GET", headers, signal });
      upstreamRequests.add(upstream);
      upstream.on("close", () => upstreamRequests.delete(upstream));
      upstream.on("error", reject);
      upstream.on("response", (answer) =>
        resolve({
          status: answer.statusCode ?? 502,
          headers: answer.headers,
          body: answer,
        }),
      );
      upstream.end();
    });
  };

  const deliver = (response: ServerResponse, upstream: UpstreamResponse) => {
    response.writeHead(
      upstream.status,
      withBridgeCors(upstream.headers, options.allowedOrigin),
    );
    upstream.body.on("error", () => response.destroy());
    upstream.body.on("aborted", () => response.destroy());
    upstream.body.pipe(response);
  };

  const readFromThisMachine = async (
    offer: LocalFileOffer,
    mux: MuxClient | null,
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const headers = [
      ...requestHeaderPairs(request, accessHeader, false),
      offer.header,
    ];
    const answer: UpstreamResponse =
      mux === null
        ? await relayGet(path, headers, signal)
        : await mux
            .request({ method: "GET", path, headers, body: null, signal })
            .then((result) => ({
              ...result,
              headers: responseHeaders(result.headers),
            }));
    if (!isLocalFileGrant(answer.headers["content-type"])) {
      deliver(response, answer);
      return true;
    }
    const grant = await readLocalFileGrant(answer.body);
    if (grant === null) return false;
    const body = await offer.source.open({
      key: offer.key,
      length: grant.length,
      offset: grant.offset,
      signal,
      ticket: grant.ticket,
    });
    deliver(response, {
      status: grant.status,
      headers: {
        ...responseHeaders(grant.headers),
        "content-length": String(grant.length),
      },
      body,
    });
    return true;
  };

  const directHttp = async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ) => {
    const abort = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) abort.abort();
    });
    const mux = await settledMux();
    if (abort.signal.aborted) return;
    const offer = offerLocalFile(
      options.localFiles?.() ?? null,
      request.method,
      path,
    );
    if (offer !== null) {
      const served = await readFromThisMachine(
        offer,
        mux,
        request,
        response,
        path,
        abort.signal,
      ).catch((error: unknown) => {
        if (!abort.signal.aborted) {
          log.warn(`reading a file on this machine failed: ${String(error)}`);
        }
        return false;
      });
      if (served || abort.signal.aborted) return;
    }
    if (mux === null) return relayHttp(request, response, path);
    const hasBody =
      request.headers["content-length"] !== undefined
        ? request.headers["content-length"] !== "0"
        : request.headers["transfer-encoding"] !== undefined;
    try {
      const result = await mux.request({
        method: request.method ?? "GET",
        path,
        headers: requestHeaderPairs(request, accessHeader, false),
        body: hasBody ? request : null,
        signal: abort.signal,
      });
      response.writeHead(
        result.status,
        withBridgeCors(responseHeaders(result.headers), options.allowedOrigin),
      );
      result.body.on("error", () => response.destroy());
      result.body.pipe(response);
    } catch (error) {
      if (abort.signal.aborted) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(502, { "content-type": "text/plain" });
      response.end(
        `bb direct link: request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const applyCors = (response: ServerResponse) => {
    if (options.allowedOrigin === null) return;
    response.setHeader("access-control-allow-origin", options.allowedOrigin);
    response.setHeader("access-control-expose-headers", "*");
    response.setHeader("vary", "origin");
  };

  const server = createServer((request, response) => {
    const path = authorize(request);
    if (path === null) {
      response.writeHead(403).end();
      return;
    }
    applyCors(response);
    if (options.allowedOrigin !== null && request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-methods": CORS_ALLOWED_METHODS,
        "access-control-allow-headers":
          request.headers["access-control-request-headers"] ?? "",
        "access-control-max-age": "600",
      });
      response.end();
      return;
    }
    void directHttp(request, response, path).catch((error: unknown) => {
      log.warn(`direct link proxy request failed: ${String(error)}`);
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
  });

  const directUpgrade = (
    mux: NonNullable<DirectLinkClient["mux"]>,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    path: string,
  ) => {
    const upstream: MuxWebSocket = mux.openWebSocket({
      path,
      headers: requestHeaderPairs(request, accessHeader, true),
      protocols: requestedProtocols(request),
    });
    const pending: Array<{ data: Buffer; isBinary: boolean }> = [];
    let downstream: WebSocket | null = null;
    upstream.once("open", (protocol: string | null) => {
      selectedProtocols.set(request, protocol);
      sockets.handleUpgrade(request, socket, head, (accepted) => {
        downstream = accepted;
        for (const message of pending) {
          forwardToClient(accepted, message.data, message.isBinary);
        }
        pending.length = 0;
        accepted.on("message", (data, isBinary) =>
          upstream.send(rawDataBytes(data), isBinary),
        );
        accepted.on("close", (code, reason) =>
          upstream.close(safeCloseCode(code), reason.toString()),
        );
        accepted.on("error", () => upstream.close(1000, "client error"));
      });
    });
    upstream.on("message", (data: Buffer, isBinary: boolean) => {
      if (downstream === null) pending.push({ data, isBinary });
      else forwardToClient(downstream, data, isBinary);
    });
    upstream.once("close", (code: number, reason: string) => {
      if (downstream === null) {
        rejectUpgrade(socket, 502, "Bad Gateway");
        return;
      }
      downstream.close(safeCloseCode(code), reason);
    });
  };

  const relayUpgrade = async (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    path: string,
  ) => {
    const target = originTargetUrl(relayBase.origin, path);
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    const headers: Record<string, string> = {};
    for (const [name, value] of requestHeaderPairs(
      request,
      accessHeader,
      true,
    )) {
      headers[name] = value;
    }
    Object.assign(headers, await options.relayHeaders());
    const upstream = new WebSocket(target, requestedProtocols(request), {
      headers,
    });
    upstreamSockets.add(upstream);
    let downstream: WebSocket | null = null;
    upstream.once("open", () => {
      selectedProtocols.set(request, upstream.protocol || null);
      sockets.handleUpgrade(request, socket, head, (accepted) => {
        downstream = accepted;
        if (options.migrateRelaySocket(path)) {
          relaySockets.set(accepted, path);
          scheduleMigration();
        }
        accepted.on("message", (data, isBinary) =>
          upstream.send(rawDataBytes(data), { binary: isBinary }),
        );
        accepted.on("close", (code, reason) => {
          relaySockets.delete(accepted);
          upstream.close(safeCloseCode(code), reason.toString());
        });
        accepted.on("error", () => upstream.terminate());
      });
    });
    upstream.on("message", (data, isBinary) => {
      if (downstream !== null) {
        forwardToClient(downstream, rawDataBytes(data), isBinary);
      }
    });
    upstream.on("close", (code, reason) => {
      upstreamSockets.delete(upstream);
      if (downstream === null) {
        rejectUpgrade(socket, 502, "Bad Gateway");
        return;
      }
      downstream.close(safeCloseCode(code), reason.toString());
    });
    upstream.on("error", (error) => {
      log.warn(`direct link proxy relay socket error: ${error.message}`);
    });
  };

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head) => {
    const path = authorize(request);
    if (path === null) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    socket.on("error", () => socket.destroy());
    void (async () => {
      const mux = await settledMux();
      if (socket.destroyed) return;
      if (mux !== null) {
        directUpgrade(mux, request, socket, head, path);
        return;
      }
      await relayUpgrade(request, socket, head, path);
    })().catch((error: unknown) => {
      log.warn(`direct link proxy upgrade failed: ${String(error)}`);
      rejectUpgrade(socket, 502, "Bad Gateway");
    });
  });

  const scheduleMigration = () => {
    if (migrateTimer !== null || client.mux === null) return;
    migrateTimer = setTimeout(() => {
      migrateTimer = null;
      if (client.mux === null) return;
      for (const socket of relaySockets.keys()) {
        socket.close(MIGRATE_CLOSE_CODE, "moving to the direct link");
      }
      relaySockets.clear();
    }, MIGRATE_DELAY_MS);
    migrateTimer.unref?.();
  };

  const onChange = () => {
    if (client.mux === null) {
      if (migrateTimer !== null) clearTimeout(migrateTimer);
      migrateTimer = null;
      return;
    }
    if (relaySockets.size > 0) scheduleMigration();
  };
  client.on("change", onChange);

  const listen = (wantedPort: number) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(wantedPort, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  if (options.preferredPort === undefined) await listen(0);
  else await listen(options.preferredPort).catch(() => listen(0));
  port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}${pathPrefix}`,
    async close() {
      closing = true;
      client.off("change", onChange);
      if (migrateTimer !== null) clearTimeout(migrateTimer);
      for (const socket of sockets.clients) socket.terminate();
      for (const socket of upstreamSockets) socket.terminate();
      for (const upstream of upstreamRequests) upstream.destroy();
      server.closeAllConnections();
      await Promise.race([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) =>
          setTimeout(resolve, SHUTDOWN_DEADLINE_MS).unref?.(),
        ),
      ]);
    },
  };
}
