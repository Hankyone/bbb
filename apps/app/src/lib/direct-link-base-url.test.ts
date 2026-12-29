import { afterEach, describe, expect, it, vi } from "vitest";

const PROXY = "http://127.0.0.1:41234/key";
const ORIGIN = "https://bee.getbb.app";

async function loadWithDesktopBase(base: string | null) {
  vi.resetModules();
  vi.stubGlobal("window", {
    location: { origin: ORIGIN },
    bbDesktop: { directLinkBaseUrl: () => base },
  });
  return import("./direct-link-base-url");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("serverRequestUrl", () => {
  it("sends relative and same-origin API requests over the desktop direct link", async () => {
    const { serverFetchInput, serverRequestUrl } =
      await loadWithDesktopBase(PROXY);
    expect(serverRequestUrl("/api/v1/threads?limit=5")).toBe(
      `${PROXY}/api/v1/threads?limit=5`,
    );
    expect(serverFetchInput(new URL(`${ORIGIN}/api/v1/files/read`))).toBe(
      `${PROXY}/api/v1/files/read`,
    );
  });

  it("leaves other origins, protocol-relative URLs and non-API paths alone", async () => {
    const { serverRequestUrl } = await loadWithDesktopBase(PROXY);
    for (const url of [
      "https://cdn.example/api/v1/x",
      "//cdn.example/api/v1/x",
      "/",
      "/assets/app.js",
      `${ORIGIN}.evil.example/api/v1/x`,
    ]) {
      expect(serverRequestUrl(url)).toBe(url);
    }
  });

  it("keeps URLs unchanged outside the desktop app", async () => {
    const { serverRequestUrl } = await loadWithDesktopBase(null);
    expect(serverRequestUrl("/api/v1/threads")).toBe("/api/v1/threads");
  });
});
