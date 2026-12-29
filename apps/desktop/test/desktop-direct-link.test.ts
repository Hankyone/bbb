import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OnBeforeRequestListenerDetails, Session } from "electron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DesktopDirectLink,
  directLinkMediaRedirectUrl,
} from "../src/desktop-direct-link.js";
import { createDirectLinkAddressStore } from "../src/direct-link-address.js";

const serverOrigin = "https://bee.getbb.app";
const proxyUrl = "http://127.0.0.1:41234/key";
const videoUrl = `${serverOrigin}/api/v1/environments/env_1/files/out/a%20b.mp4?ref=HEAD`;

describe("directLinkMediaRedirectUrl", () => {
  it.each([
    ["media", "GET"],
    ["image", "GET"],
    ["object", "HEAD"],
  ])(
    "moves %s %s loads of server files onto the direct link",
    (resourceType, method) => {
      expect(
        directLinkMediaRedirectUrl({
          url: videoUrl,
          method,
          resourceType,
          serverOrigin,
          proxyUrl,
        }),
      ).toBe(
        `${proxyUrl}/api/v1/environments/env_1/files/out/a%20b.mp4?ref=HEAD`,
      );
    },
  );

  it.each([
    ["script fetches, which need same-origin CORS", { resourceType: "xhr" }],
    ["the app page itself", { resourceType: "mainFrame" }],
    ["frames that host previews", { resourceType: "subFrame" }],
    ["writes", { method: "POST" }],
    ["other sites", { url: "https://cdn.example/api/v1/x.png" }],
    ["server paths outside the API", { url: `${serverOrigin}/assets/app.js` }],
  ])("leaves %s alone", (_label, overrides) => {
    expect(
      directLinkMediaRedirectUrl({
        url: videoUrl,
        method: "GET",
        resourceType: "media",
        serverOrigin,
        proxyUrl,
        ...overrides,
      }),
    ).toBeNull();
  });
});

describe("DesktopDirectLink address", () => {
  type BeforeRequest = (
    details: OnBeforeRequestListenerDetails,
    callback: (response: { redirectURL?: string }) => void,
  ) => void;
  const links: DesktopDirectLink[] = [];
  let relay: Server;
  let relayUrl: string;
  let userDataPath: string;

  beforeEach(async () => {
    userDataPath = await mkdtemp(join(tmpdir(), "bb-direct-link-"));
    relay = createServer((_request, response) => response.writeHead(503).end());
    await new Promise<void>((resolve) =>
      relay.listen(0, "127.0.0.1", () => resolve()),
    );
    relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await Promise.all(links.splice(0).map((link) => link.stop()));
    relay.closeAllConnections();
    await new Promise((resolve) => relay.close(resolve));
    await rm(userDataPath, { recursive: true, force: true });
  });

  async function open(serverUrl = relayUrl) {
    let beforeRequest: BeforeRequest | null = null;
    const link = new DesktopDirectLink({
      serverUrl,
      session: {
        cookies: { get: async () => [] },
        webRequest: {
          onBeforeRequest: (filter: unknown, listener?: BeforeRequest) => {
            if (filter !== null) beforeRequest = listener ?? null;
          },
        },
      } as unknown as Session,
      addresses: createDirectLinkAddressStore({
        encryption: {
          isEncryptionAvailable: () => true,
          encryptString: (text) => Buffer.from(text).reverse(),
          decryptString: (bytes) => Buffer.from(bytes).reverse().toString(),
        },
        userDataPath,
      }),
      localMachine: () => null,
      log: { info: () => {}, warn: () => {} },
    });
    links.push(link);
    await link.start();
    const base = link.baseUrlFor(serverUrl, true);
    if (base === null) throw new Error("The bridge did not start");
    const imageUrl = await new Promise<string | undefined>((resolve) =>
      beforeRequest?.(
        {
          url: `${serverUrl}/api/v1/a.png`,
          method: "GET",
          resourceType: "image",
        } as OnBeforeRequestListenerDetails,
        (response) => resolve(response.redirectURL),
      ),
    );
    return { link, base: new URL(base), imageUrl };
  }

  it("loads images from one address, with or without a direct connection, across restarts", async () => {
    const first = await open();
    expect(first.imageUrl).toBe(`${first.base.href}/api/v1/a.png`);
    await first.link.stop();
    const second = await open();
    expect(second.base.href).toBe(first.base.href);
    expect(second.imageUrl).toBe(first.imageUrl);
  });

  it("moves to another port when the last one is taken, and never shares an address between servers", async () => {
    const first = await open();
    const second = await open();
    expect(second.base.port).not.toBe(first.base.port);
    const other = await open(relayUrl.replace("127.0.0.1", "localhost"));
    expect(other.base.pathname).not.toBe(first.base.pathname);
  });
});
