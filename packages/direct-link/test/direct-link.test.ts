import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import nodeDataChannel, { type PeerConnection } from "node-datachannel";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { directLinkOfferRequestSchema } from "@bb/server-contract";
import {
  DIRECT_LINK_OFFERS_PATH,
  DirectLinkClient,
  DirectLinkCapacityError,
  DirectLinkServer,
  DirectLinkUnavailableError,
  type DirectLinkPeerAuth,
  shutdownDirectLinkRuntime,
  startDirectLinkProxy,
  type DirectLinkClientState,
  type DirectLinkProxy,
} from "../src/index.js";

const ACCESS_HEADER = "x-test-proxy-key";
const ACCESS_KEY = "secret-key";
const TEST_TUNNEL_MARKER = {
  header: "x-bb-tunnel-marker",
  value: "test-marker",
};
const HUGE_BODY_BYTES = 48 * 1024 * 1024;

const createLocalPeer = (name: string) =>
  new nodeDataChannel.PeerConnection(name, { iceServers: [] });

interface Origin {
  url: string;
  seen: Array<{
    via: "origin";
    headers: IncomingMessage["headers"];
    url: string;
  }>;
  close(): Promise<void>;
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function startOrigin(label: string): Promise<Origin> {
  const seen: Origin["seen"] = [];
  const server = createServer(async (request, response) => {
    seen.push({
      via: "origin",
      headers: request.headers,
      url: `${request.method} ${request.url}`,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    if (request.url === "/huge") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      const piece = Buffer.alloc(256 * 1024, 9);
      let sent = 0;
      const pump = () => {
        while (sent < HUGE_BODY_BYTES) {
          sent += piece.byteLength;
          if (!response.write(piece)) {
            response.once("drain", pump);
            return;
          }
        }
        response.end();
      };
      pump();
      return;
    }
    if (request.url === "/big") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(Buffer.alloc(3 * 1024 * 1024, 7));
      return;
    }
    response.writeHead(200, {
      "content-type": "application/json",
      "x-served-by": label,
      "access-control-allow-origin": "http://127.0.0.1:38886",
    });
    response.end(
      JSON.stringify({
        method: request.method,
        url: request.url,
        bodyBytes: body.byteLength,
        bodySum: body.reduce((sum, byte) => (sum + byte) % 65521, 0),
        gateAuth: request.headers["x-bb-gate-auth"] ?? null,
        gateMachineId: request.headers["x-bb-gate-machine-id"] ?? null,
      }),
    );
  });
  const sockets = new WebSocketServer({
    server,
    handleProtocols: (protocols) => (protocols.has("bb") ? "bb" : false),
  });
  sockets.on("connection", (socket, request) => {
    socket.send(`hello from ${label} ${request.headers["x-bb-gate-auth"]}`);
    socket.on("message", (data, isBinary) =>
      socket.send(data, { binary: isBinary }),
    );
  });
  const url = await listen(server);
  return {
    url,
    seen,
    async close() {
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface Relay {
  url: string;
  offers: number;
  refuseOffers: boolean;
  relayed: string[];
  close(): Promise<void>;
}

async function startRelay(
  origin: Origin,
  directServer: DirectLinkServer | null,
  peerAuth: DirectLinkPeerAuth,
): Promise<Relay> {
  const relay: Relay = {
    url: "",
    offers: 0,
    refuseOffers: false,
    relayed: [],
    close: async () => {},
  };
  const server = createServer(async (request, response) => {
    if (request.headers["x-relay-auth"] !== "ok") {
      response.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (request.url === DIRECT_LINK_OFFERS_PATH) {
      if (relay.refuseOffers) {
        response.writeHead(503).end();
        return;
      }
      if (directServer === null) {
        response.writeHead(404).end();
        return;
      }
      relay.offers += 1;
      const offer = directLinkOfferRequestSchema.parse(
        JSON.parse(Buffer.concat(chunks).toString()),
      );
      const answer = await directServer.accept({
        ...offer,
        auth: peerAuth,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(answer));
      return;
    }
    if (request.url === "/forever") {
      response.writeHead(200, { "content-type": "text/plain" });
      const timer = setInterval(() => response.write("x".repeat(1024)), 10);
      response.on("close", () => clearInterval(timer));
      return;
    }
    if (request.url?.includes("/renew")) {
      response.writeHead(204).end();
      return;
    }
    relay.relayed.push(`${request.method} ${request.url}`);
    const upstream = await fetch(new URL(request.url ?? "/", origin.url), {
      method: request.method,
      headers: { "x-bb-gate-auth": "machine", "x-relayed": "1" },
      ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
    });
    response.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "text/plain",
      "x-served-by": "relay",
      "access-control-allow-origin": "http://127.0.0.1:38886",
    });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket) => {
    socket.send("hello from relay");
    socket.on("message", (data, isBinary) =>
      socket.send(data, { binary: isBinary }),
    );
  });
  relay.url = await listen(server);
  relay.close = async () => {
    for (const client of sockets.clients) client.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return relay;
}

function waitForState(
  client: DirectLinkClient,
  kind: DirectLinkClientState["kind"],
): Promise<DirectLinkClientState> {
  if (client.state.kind === kind) return Promise.resolve(client.state);
  return new Promise((resolve) => {
    const onChange = (state: DirectLinkClientState) => {
      if (state.kind !== kind) return;
      client.off("change", onChange);
      resolve(state);
    };
    client.on("change", onChange);
  });
}

function openSocket(url: string, protocols: string[] = ["bb"]) {
  const socket = new WebSocket(url.replace(/^http/, "ws"), protocols, {
    headers: { [ACCESS_HEADER]: ACCESS_KEY },
  });
  const messages: Array<{ data: Buffer; isBinary: boolean }> = [];
  const waiters: Array<() => void> = [];
  socket.on("message", (data, isBinary) => {
    messages.push({ data: data as Buffer, isBinary });
    for (const wake of waiters.splice(0)) wake();
  });
  const next = async () => {
    while (messages.length === 0) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    return messages.shift()!;
  };
  const opened = new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  const closed = new Promise<number>((resolve) =>
    socket.once("close", (code) => resolve(code)),
  );
  return { socket, next, opened, closed };
}

const cleanups: Array<() => Promise<void> | void> = [];

async function localOffer(): Promise<string> {
  const peer = createLocalPeer("offer");
  cleanups.push(() => peer.close());
  peer.createDataChannel("probe");
  await new Promise<void>((resolve) => {
    peer.onGatheringStateChange((state) => {
      if (state === "complete") resolve();
    });
    if (peer.gatheringState() === "complete") resolve();
  });
  return peer.localDescription()!.sdp;
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

afterAll(() => {
  shutdownDirectLinkRuntime();
});

async function setup(options: {
  serverSupportsDirect: boolean;
  clientPeer?: () => Promise<PeerConnection>;
  peerAuth?: DirectLinkPeerAuth;
}) {
  const origin = await startOrigin("origin");
  cleanups.push(() => origin.close());
  const directServer = options.serverSupportsDirect
    ? new DirectLinkServer({
        getLoopbackBaseUrl: () => origin.url,
        tunnelMarker: TEST_TUNNEL_MARKER,
        log: { warn: () => {} },
        createPeer: createLocalPeer,
      })
    : null;
  if (directServer !== null) cleanups.push(() => directServer.stop());
  const relay = await startRelay(
    origin,
    directServer,
    options.peerAuth ?? { kind: "session", machineId: null },
  );
  cleanups.push(() => relay.close());
  const relayHeaders = async () => ({ "x-relay-auth": "ok" });
  const client = new DirectLinkClient({
    relayUrl: relay.url,
    label: "test-mac",
    appOrigin: null,
    relayHeaders,
    log: { warn: () => {} },
    createPeer: options.clientPeer ?? createLocalPeer,
  });
  cleanups.push(() => client.stop());
  const proxy: DirectLinkProxy = await startDirectLinkProxy({
    client,
    relayUrl: relay.url,
    relayHeaders,
    accessKey: { header: ACCESS_HEADER, value: ACCESS_KEY },
    allowedOrigin: null,
    migrateRelaySocket: (path) => path === "/ws",
    log: { warn: () => {} },
  });
  cleanups.push(() => proxy.close());
  return { origin, relay, directServer, client, proxy };
}

async function proxyFetch(
  proxy: DirectLinkProxy,
  path: string,
  init: RequestInit = {},
) {
  return fetch(`${proxy.url}${path}`, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string>),
      [ACCESS_HEADER]: ACCESS_KEY,
    },
  });
}

describe("direct link", () => {
  it("carries HTTP over the direct link with the peer's identity and strips forged gate headers", async () => {
    const { client, proxy, directServer } = await setup({
      serverSupportsDirect: true,
    });
    client.start();
    const state = await waitForState(client, "direct");
    expect(state).toMatchObject({ kind: "direct", path: "local-network" });

    const body = Buffer.alloc(2_500_000);
    for (let index = 0; index < body.length; index++) body[index] = index % 251;
    const response = await proxyFetch(proxy, "/echo?x=1", {
      method: "POST",
      body,
      headers: {
        "x-bb-gate-auth": "session",
        "x-bb-gate-machine-id": "forged",
      },
    });
    expect(response.headers.get("x-served-by")).toBe("origin");
    expect(await response.json()).toEqual({
      method: "POST",
      url: "/echo?x=1",
      bodyBytes: body.byteLength,
      bodySum: body.reduce((sum, byte) => (sum + byte) % 65521, 0),
      gateAuth: "session",
      gateMachineId: null,
    });

    const big = await proxyFetch(proxy, "/big");
    const bytes = Buffer.from(await big.arrayBuffer());
    expect(bytes.byteLength).toBe(3 * 1024 * 1024);
    expect(bytes.every((byte) => byte === 7)).toBe(true);

    expect(directServer!.list()).toMatchObject([
      { label: "test-mac", auth: "session", state: "open" },
    ]);
  });

  it("carries WebSockets over the direct link, including messages larger than one fragment", async () => {
    const { client, proxy } = await setup({ serverSupportsDirect: true });
    client.start();
    await waitForState(client, "direct");

    const ws = openSocket(`${proxy.url}/ws`);
    await ws.opened;
    expect(ws.socket.protocol).toBe("bb");
    expect((await ws.next()).data.toString()).toBe("hello from origin session");

    const large = Buffer.alloc(300_000, 3);
    ws.socket.send(large, { binary: true });
    const echoed = await ws.next();
    expect(echoed.isBinary).toBe(true);
    expect(Buffer.compare(echoed.data, large)).toBe(0);

    ws.socket.send("text frame");
    const text = await ws.next();
    expect(text.isBinary).toBe(false);
    expect(text.data.toString()).toBe("text frame");
    ws.socket.close(1000);
    expect(await ws.closed).toBe(1000);
  });

  it("uses the relay when the server does not offer direct links", async () => {
    const { client, proxy } = await setup({ serverSupportsDirect: false });
    client.start();
    const state = await waitForState(client, "relay");
    expect(state).toMatchObject({ kind: "relay" });

    const response = await proxyFetch(proxy, "/plain");
    expect(response.headers.get("x-served-by")).toBe("relay");

    const ws = openSocket(`${proxy.url}/ws`, []);
    await ws.opened;
    expect((await ws.next()).data.toString()).toBe("hello from relay");
    ws.socket.close(1000);
  });

  it("falls back to the relay when the direct link drops, then moves relayed sockets back once it returns", async () => {
    const { client, proxy, directServer, relay } = await setup({
      serverSupportsDirect: true,
    });
    client.start();
    await waitForState(client, "direct");
    const directSocket = openSocket(`${proxy.url}/ws`);
    await directSocket.opened;
    await directSocket.next();

    relay.refuseOffers = true;
    const relayed = waitForState(client, "relay");
    for (const peer of directServer!.list()) {
      directServer!.close(peer.peerId, "test drop");
    }
    await relayed;
    expect(await directSocket.closed).toBe(1000);

    const duringOutage = openSocket(`${proxy.url}/ws`, []);
    await duringOutage.opened;
    expect((await duringOutage.next()).data.toString()).toBe(
      "hello from relay",
    );

    relay.refuseOffers = false;
    const restored = waitForState(client, "direct");
    client.reconnectNow();
    await restored;
    expect(relay.offers).toBeGreaterThanOrEqual(2);
    expect(await duringOutage.closed).toBe(1012);

    const response = await proxyFetch(proxy, "/after");
    expect(response.headers.get("x-served-by")).toBe("origin");
  }, 20_000);

  it("keeps serving through the relay when the WebRTC runtime cannot load", async () => {
    const { relay, proxy, client } = await setup({
      serverSupportsDirect: true,
      clientPeer: () =>
        Promise.reject(new DirectLinkUnavailableError("native module missing")),
    });
    client.start();
    const state = await waitForState(client, "relay");
    expect(state).toMatchObject({ reason: "native module missing" });
    expect(
      state.kind === "relay" && state.nextAttemptAt !== null
        ? state.nextAttemptAt - Date.now()
        : 0,
    ).toBeGreaterThan(20 * 60_000);
    expect(relay.offers).toBe(0);

    const response = await proxyFetch(proxy, "/plain");
    expect(response.status).toBe(200);
  });

  it("refuses proxy requests without the access key or from a non-loopback host name", async () => {
    const { proxy } = await setup({ serverSupportsDirect: false });
    expect((await fetch(`${proxy.url}/plain`)).status).toBe(403);
    const rebound = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${proxy.url}/plain`,
        { headers: { [ACCESS_HEADER]: ACCESS_KEY, host: "evil.example:80" } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(rebound).toBe(403);
  });

  it("limits a machine's direct link to the paths the relay allows machines", async () => {
    const { client, proxy } = await setup({
      serverSupportsDirect: true,
      peerAuth: { kind: "machine", machineId: "mach_1" },
    });
    client.start();
    await waitForState(client, "direct");
    expect((await proxyFetch(proxy, "/echo")).status).toBe(403);
    const allowed = await proxyFetch(proxy, "/api/v1/echo");
    expect(allowed.headers.get("x-served-by")).toBe("origin");
    const ws = openSocket(`${proxy.url}/ws`);
    await expect(ws.opened).rejects.toThrow();
  });

  it("admits concurrent offers only up to the server's limit", async () => {
    const origin = await startOrigin("origin");
    cleanups.push(() => origin.close());
    const server = new DirectLinkServer({
      getLoopbackBaseUrl: () => origin.url,
      tunnelMarker: TEST_TUNNEL_MARKER,
      log: { warn: () => {} },
      maxPeers: 1,
      createPeer: async (name) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return createLocalPeer(name);
      },
    });
    cleanups.push(() => server.stop());
    const offers = await Promise.all([1, 2, 3].map(() => localOffer()));
    const results = await Promise.allSettled(
      offers.map((sdp, index) =>
        server.accept({
          sdp,
          label: `device-${index}`,
          appOrigin: null,
          auth: { kind: "machine", machineId: `mach_${index}` },
        }),
      ),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter(
        (result) =>
          result.status === "rejected" &&
          result.reason instanceof DirectLinkCapacityError,
      ),
    ).toHaveLength(2);
    expect(server.list()).toHaveLength(1);
  });

  it("refuses proxy paths that would leave the relay origin", async () => {
    const { proxy, relay } = await setup({ serverSupportsDirect: false });
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${proxy.url}/x`,
        { headers: { [ACCESS_HEADER]: ACCESS_KEY }, path: "//127.0.0.1:1/x" },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(status).toBe(403);
    expect(relay.offers).toBe(0);
  });

  it.each([
    { route: "relay", serverSupportsDirect: false },
    { route: "direct", serverSupportsDirect: true },
  ])(
    "serves a browser page only from the allowed origin, with its own CORS headers ($route)",
    async ({ serverSupportsDirect }) => {
      const { client, relay } = await setup({ serverSupportsDirect });
      if (serverSupportsDirect) {
        client.start();
        await waitForState(client, "direct");
      }
      const bridge = await startDirectLinkProxy({
        client,
        relayUrl: relay.url,
        relayHeaders: async () => ({ "x-relay-auth": "ok" }),
        accessKey: { pathPrefix: "/secret" },
        allowedOrigin: "https://bee.getbb.app",
        migrateRelaySocket: () => false,
        log: { warn: () => {} },
      });
      cleanups.push(() => bridge.close());
      expect((await fetch(`${bridge.url}/plain`)).status).toBe(200);
      expect(
        (await fetch(`${bridge.url}/plain`, { method: "POST", body: "x" }))
          .status,
      ).toBe(403);
      expect(
        (await fetch(`${bridge.url.replace("/secret", "/guess")}/plain`))
          .status,
      ).toBe(403);
      expect(
        (
          await fetch(`${bridge.url}/plain`, {
            headers: { origin: "https://evil.example" },
          })
        ).status,
      ).toBe(403);
      const preflight = await fetch(`${bridge.url}/plain`, {
        method: "OPTIONS",
        headers: {
          origin: "https://bee.getbb.app",
          "access-control-request-headers": "x-bb-app-surface",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(
        "https://bee.getbb.app",
      );
      expect(preflight.headers.get("access-control-allow-headers")).toBe(
        "x-bb-app-surface",
      );
      const response = await fetch(`${bridge.url}/plain`, {
        headers: { origin: "https://bee.getbb.app" },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-served-by")).toBe(
        serverSupportsDirect ? "origin" : "relay",
      );
      expect(response.headers.get("access-control-allow-origin")).toBe(
        "https://bee.getbb.app",
      );
    },
  );

  it("holds a large response while its reader is paused, then delivers all of it", async () => {
    const { client, directServer } = await setup({
      serverSupportsDirect: true,
    });
    client.start();
    await waitForState(client, "direct");
    const response = await client.mux!.request({
      method: "GET",
      path: "/huge",
      headers: [],
      body: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const sentWhilePaused = directServer!.list()[0]!.bytesSent;
    expect(sentWhilePaused).toBeLessThan(HUGE_BODY_BYTES / 3);
    let received = 0;
    for await (const chunk of response.body) {
      received += (chunk as Buffer).byteLength;
    }
    expect(received).toBe(HUGE_BODY_BYTES);
  }, 30_000);

  it("closes promptly while a response is still streaming", async () => {
    const { proxy } = await setup({ serverSupportsDirect: false });
    const response = await proxyFetch(proxy, "/forever");
    const reader = response.body!.getReader();
    await reader.read();
    const startedAt = Date.now();
    await proxy.close();
    expect(Date.now() - startedAt).toBeLessThan(2_500);
    await expect(
      (async () => {
        for (;;) {
          const { done } = await reader.read();
          if (done) return;
        }
      })(),
    ).rejects.toThrow();
  });

  it("drops a request that is cancelled while waiting for a link to settle", async () => {
    const { client, proxy, relay, origin } = await setup({
      serverSupportsDirect: true,
      clientPeer: async () => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        return createLocalPeer("slow");
      },
    });
    client.start();
    const abort = new AbortController();
    const pending = proxyFetch(proxy, "/cancelled", {
      method: "POST",
      signal: abort.signal,
    }).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 200));
    abort.abort();
    await pending;
    await waitForState(client, "direct");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(origin.seen.map((entry) => entry.url)).not.toContain(
      "POST /cancelled",
    );
    expect(relay.relayed).not.toContain("POST /cancelled");
  }, 10_000);

  it("caps links per device without displacing other devices", async () => {
    const origin = await startOrigin("origin");
    cleanups.push(() => origin.close());
    const server = new DirectLinkServer({
      getLoopbackBaseUrl: () => origin.url,
      tunnelMarker: TEST_TUNNEL_MARKER,
      log: { warn: () => {} },
      createPeer: createLocalPeer,
    });
    cleanups.push(() => server.stop());
    const session = { kind: "session" as const, machineId: null };
    for (const label of [
      "Mac app",
      "Windows app",
      "Phone",
      "Tablet",
      "Laptop",
    ]) {
      await server.accept({
        sdp: await localOffer(),
        label,
        appOrigin: null,
        auth: session,
      });
    }
    expect(server.list()).toHaveLength(5);
    for (let index = 0; index < 4; index++) {
      await server.accept({
        sdp: await localOffer(),
        label: "Mac app",
        appOrigin: null,
        auth: session,
      });
    }
    const labels = server.list().map((link) => link.label);
    expect(labels.filter((label) => label === "Mac app")).toHaveLength(4);
    expect(labels).toEqual(
      expect.arrayContaining(["Windows app", "Phone", "Tablet", "Laptop"]),
    );
  });

  it("only renews a lease for the identity that opened it", async () => {
    const { client, directServer } = await setup({
      serverSupportsDirect: true,
      peerAuth: { kind: "machine", machineId: "mach_1" },
    });
    client.start();
    await waitForState(client, "direct");
    const [peer] = directServer!.list();
    expect(
      directServer!.renew(peer!.peerId, { kind: "session", machineId: null }),
    ).toBe("forbidden");
    expect(
      directServer!.renew(peer!.peerId, {
        kind: "machine",
        machineId: "mach_1",
      }),
    ).toBe("renewed");
    expect(
      directServer!.renew("dl_missing", {
        kind: "machine",
        machineId: "mach_1",
      }),
    ).toBe("unknown");
  });
});
