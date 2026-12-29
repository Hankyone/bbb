import { once } from "node:events";
import nodeDataChannel from "node-datachannel";
import { afterAll, afterEach, expect, it } from "vitest";
import WebSocket from "ws";
import { upsertHost } from "@bb/db";
import {
  DirectLinkClient,
  shutdownDirectLinkRuntime,
  startDirectLinkProxy,
  type DirectLinkClientState,
  type DirectLinkProxy,
} from "@bb/direct-link";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const PROXY_KEY_HEADER = "x-test-direct-link-key";
const PROXY_KEY = "test-key";

let server: RunningTestServer | undefined;
let client: DirectLinkClient | undefined;
let proxy: DirectLinkProxy | undefined;

afterEach(async () => {
  await proxy?.close();
  client?.stop();
  await server?.close();
  proxy = undefined;
  client = undefined;
  server = undefined;
});

afterAll(() => {
  shutdownDirectLinkRuntime();
});

function waitForDirect(link: DirectLinkClient): Promise<DirectLinkClientState> {
  return new Promise((resolve, reject) => {
    const check = (state: DirectLinkClientState) => {
      if (state.kind === "direct") resolve(state);
      if (state.kind === "relay") {
        reject(new Error(`direct link fell back: ${state.reason}`));
      }
    };
    link.on("change", check);
    check(link.state);
  });
}

const APP_ORIGIN = "https://bee.getbb.app";

function relayed(
  running: RunningTestServer,
  gateHeaders: Record<string, string>,
): Record<string, string> {
  return {
    "x-bb-tunnel-marker": running.deps.access.tunnelMarker,
    ...gateHeaders,
  };
}

async function openDirectLink(gateHeaders: Record<string, string>) {
  server = await startTestServer();
  const running = server;
  const relayHeaders = async () => relayed(running, gateHeaders);
  client = new DirectLinkClient({
    relayUrl: server.baseUrl,
    label: "test-mac",
    appOrigin: gateHeaders["x-bb-gate-auth"] === "session" ? APP_ORIGIN : null,
    relayHeaders,
    log: { warn: () => {} },
    createPeer: (name) =>
      new nodeDataChannel.PeerConnection(name, { iceServers: [] }),
  });
  const direct = waitForDirect(client);
  client.start();
  await direct;
  proxy = await startDirectLinkProxy({
    client,
    relayUrl: server.baseUrl,
    relayHeaders,
    accessKey: { header: PROXY_KEY_HEADER, value: PROXY_KEY },
    allowedOrigin: null,
    migrateRelaySocket: () => false,
    log: { warn: () => {} },
  });
  return { server, proxy };
}

function viaProxy(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${proxy!.url}${path}`, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      [PROXY_KEY_HEADER]: PROXY_KEY,
    },
  });
}

it("only sets up direct links for requests that arrived through the relay", async () => {
  server = await startTestServer();
  const response = await fetch(`${server.baseUrl}/api/v1/server/direct-links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sdp: "v=0", label: "local", appOrigin: null }),
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    code: "direct_link_requires_relay",
  });
});

it("serves the bb API and realtime socket over a direct link with the relay's session identity", async () => {
  const { server } = await openDirectLink({ "x-bb-gate-auth": "session" });

  const threads = await viaProxy("/api/v1/threads");
  expect(threads.status).toBe(200);

  const socket = new WebSocket(`${proxy!.url.replace("http", "ws")}/ws`, {
    headers: { [PROXY_KEY_HEADER]: PROXY_KEY },
  });
  await once(socket, "open");
  socket.close(1000);

  const links = await fetch(`${server.baseUrl}/api/v1/server/direct-links`);
  expect(await links.json()).toMatchObject({
    links: [
      {
        label: "test-mac",
        auth: "session",
        machineId: null,
        state: "open",
        path: "local-network",
      },
    ],
  });
});

it("applies machine restrictions to requests from a machine's direct link", async () => {
  await openDirectLink({
    "x-bb-gate-auth": "machine",
    "x-bb-gate-machine-id": "mach_test",
  });
  const forged = await viaProxy("/api/v1/server/move", {
    headers: relayed(server!, { "x-bb-gate-auth": "session" }),
  });
  expect(forged.status).toBe(403);
  expect(await forged.json()).toMatchObject({
    code: "machine_host_management_forbidden",
  });

  upsertHost(server!.db, server!.hub, {
    id: "host_named",
    name: "Studio-Mac",
    connectMachineId: "mach_test",
  });
  const links = await fetch(`${server!.baseUrl}/api/v1/server/direct-links`);
  expect(await links.json()).toMatchObject({
    links: [{ label: "Studio-Mac", auth: "machine", machineId: "mach_test" }],
  });
});

it("refuses to renew a direct link for a different identity", async () => {
  const { server } = await openDirectLink({ "x-bb-gate-auth": "session" });
  const listing = await fetch(`${server.baseUrl}/api/v1/server/direct-links`);
  const {
    links: [link],
  } = (await listing.json()) as { links: Array<{ peerId: string }> };
  const renew = (headers: Record<string, string>) =>
    fetch(
      `${server.baseUrl}/api/v1/server/direct-links/${link!.peerId}/renew`,
      { method: "POST", headers: relayed(server, headers) },
    );
  expect(
    (
      await renew({
        "x-bb-gate-auth": "machine",
        "x-bb-gate-machine-id": "mach_other",
      })
    ).status,
  ).toBe(403);
  expect((await renew({ "x-bb-gate-auth": "session" })).status).toBe(200);
});

it("accepts offers from clients that predate the app origin field", async () => {
  server = await startTestServer();
  const response = await fetch(`${server.baseUrl}/api/v1/server/direct-links`, {
    method: "POST",
    headers: relayed(server, {
      "content-type": "application/json",
      "x-bb-gate-auth": "machine",
      "x-bb-gate-machine-id": "mach_old",
    }),
    body: JSON.stringify({ sdp: "v=0", label: "old daemon" }),
  });
  expect(await response.json()).toMatchObject({
    code: "direct_link_offer_rejected",
  });
});

it("refuses lease renewals and new links that arrive over a direct link", async () => {
  const { server } = await openDirectLink({ "x-bb-gate-auth": "session" });
  const listing = await fetch(`${server.baseUrl}/api/v1/server/direct-links`);
  const {
    links: [link],
  } = (await listing.json()) as { links: Array<{ peerId: string }> };
  const renew = await viaProxy(
    `/api/v1/server/direct-links/${link!.peerId}/renew`,
    { method: "POST" },
  );
  expect(renew.status).toBe(403);
  expect(await renew.json()).toMatchObject({
    code: "direct_link_requires_relay",
  });
  const offer = await viaProxy("/api/v1/server/direct-links", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sdp: "v=0", label: "nested", appOrigin: null }),
  });
  expect(offer.status).toBe(403);
});

it("keeps the server's origin check for requests on a session's direct link", async () => {
  await openDirectLink({ "x-bb-gate-auth": "session" });
  const opaque = await viaProxy("/api/v1/threads", {
    headers: { origin: "null" },
  });
  expect(opaque.status).toBe(403);
  expect(await opaque.json()).toMatchObject({ code: "forbidden_origin" });
  const foreign = await viaProxy("/api/v1/threads", {
    headers: { origin: "https://evil.example" },
  });
  expect(foreign.status).toBe(403);
  const app = await viaProxy("/api/v1/threads", {
    headers: { origin: APP_ORIGIN },
  });
  expect(app.status).toBe(200);
});

it("keeps sessions on a direct link away from daemon-only internal routes", async () => {
  await openDirectLink({ "x-bb-gate-auth": "session" });
  const response = await viaProxy("/internal/hosts/enroll-key", {
    method: "POST",
  });
  expect(response.status).toBe(403);
});
