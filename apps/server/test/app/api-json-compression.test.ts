import { Buffer } from "node:buffer";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import {
  applyJsonTextDelta,
  JSON_TEXT_DELTA_CONTENT_TYPE,
} from "@bb/server-contract";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { describe, expect, it } from "vitest";
import { apiJsonCompression } from "../../src/api-response-compression.js";
import { withTestHarness } from "../helpers/test-app.js";

const LARGE_PAYLOAD = {
  rows: Array.from({ length: 200 }, (_, index) => ({
    id: `row-${index}`,
    title: `Thread ${index} with a reasonably long title for compression`,
  })),
};
const SMALL_PAYLOAD = { ok: true };

function createHarnessApp(): Hono {
  const app = new Hono();
  const compressResponse = compress();
  const compressApiJson = apiJsonCompression();
  app.use("*", (context, next) =>
    compressResponse(context, async () => {
      await compressApiJson(context, next);
    }),
  );
  app.get("/api/v1/large", (context) => context.json(LARGE_PAYLOAD));
  app.get("/api/v1/small", (context) => context.json(SMALL_PAYLOAD));
  app.get("/api/v1/plugins/demo/http/*", () => {
    let pushed = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pushed) {
          controller.close();
          return;
        }
        pushed = true;
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify(LARGE_PAYLOAD)),
        );
      },
    });
    return new Response(body, {
      headers: { "content-type": "application/json" },
    });
  });
  app.get("/internal/tool", (context) => context.json(LARGE_PAYLOAD));
  return app;
}

describe("API JSON compression", () => {
  it("sends Brotli with an exact Content-Length and Vary for large JSON", async () => {
    const app = createHarnessApp();
    const response = await app.request("/api/v1/large", {
      headers: { "accept-encoding": "gzip, deflate, br" },
    });
    expect(response.headers.get("content-encoding")).toBe("br");
    expect(response.headers.get("vary")).toBe("Accept-Encoding");
    expect(response.headers.get("content-type")).toContain("application/json");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get("content-length")).toBe(String(bytes.length));
    expect(JSON.parse(brotliDecompressSync(bytes).toString("utf8"))).toEqual(
      LARGE_PAYLOAD,
    );
  });

  it("falls back to gzip when Brotli is not accepted and honours q=0", async () => {
    const app = createHarnessApp();
    const gzipResponse = await app.request("/api/v1/large", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(gzipResponse.headers.get("content-encoding")).toBe("gzip");
    const gzipBytes = Buffer.from(await gzipResponse.arrayBuffer());
    expect(gzipResponse.headers.get("content-length")).toBe(
      String(gzipBytes.length),
    );
    expect(JSON.parse(gunzipSync(gzipBytes).toString("utf8"))).toEqual(
      LARGE_PAYLOAD,
    );

    const gzipPreferred = await app.request("/api/v1/large", {
      headers: { "accept-encoding": "br;q=0, gzip;q=1" },
    });
    expect(gzipPreferred.headers.get("content-encoding")).toBe("gzip");
  });

  it("leaves small JSON identity-encoded with a Content-Length", async () => {
    const app = createHarnessApp();
    const response = await app.request("/api/v1/small", {
      headers: { "accept-encoding": "gzip, br" },
    });
    expect(response.headers.has("content-encoding")).toBe(false);
    expect(response.headers.get("content-length")).toBe(
      String(JSON.stringify(SMALL_PAYLOAD).length),
    );
    expect(await response.json()).toEqual(SMALL_PAYLOAD);
  });

  it("answers an unchanged body with an empty 304 and a changed one in full", async () => {
    const app = new Hono();
    let rows = LARGE_PAYLOAD.rows;
    app.use("*", apiJsonCompression());
    app.get("/api/v1/large", (context) => context.json({ rows }));
    app.get("/api/v1/private", (context) => {
      context.header("cache-control", "no-store");
      return context.json(LARGE_PAYLOAD);
    });
    const first = await app.request("/api/v1/large");
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^W\/"/u);

    const headers = { "accept-encoding": "br", "if-none-match": etag };
    const unchanged = await app.request("/api/v1/large", { headers });
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get("etag")).toBe(etag);
    expect(unchanged.headers.has("content-encoding")).toBe(false);
    expect((await unchanged.arrayBuffer()).byteLength).toBe(0);

    rows = rows.slice(1);
    const changed = await app.request("/api/v1/large", { headers });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);

    const uncached = await app.request("/api/v1/private");
    expect(uncached.headers.has("etag")).toBe(false);
  });

  it("sends only the changed part to a client that holds the previous body", async () => {
    const app = new Hono();
    let threads = Array.from({ length: 400 }, (_, id) => ({
      id,
      status: { kind: "idle" },
    }));
    app.use("*", apiJsonCompression());
    app.get("/api/v1/threads", (context) => context.json({ threads }));
    const accept = `application/json, ${JSON_TEXT_DELTA_CONTENT_TYPE}`;
    const first = await app.request("/api/v1/threads", { headers: { accept } });
    const etag = first.headers.get("etag") ?? "";
    const base = await first.text();
    expect(first.headers.get("content-type")).toContain("application/json");

    threads = threads.map((thread) =>
      thread.id === 7 ? { ...thread, status: { kind: "active" } } : thread,
    );
    const headers = { "if-none-match": etag };
    const full = await app.request("/api/v1/threads", { headers });
    const fullText = await full.text();
    const changed = await app.request("/api/v1/threads", {
      headers: { ...headers, accept },
    });
    expect(changed.headers.get("content-type")).toBe(
      JSON_TEXT_DELTA_CONTENT_TYPE,
    );
    expect(changed.headers.get("etag")).toBe(full.headers.get("etag"));
    const delta = await changed.text();
    expect(delta.length).toBeLessThan(fullText.length / 50);
    expect(applyJsonTextDelta(base, JSON.parse(delta))).toBe(fullText);
  });

  it("does not buffer plugin http handlers or internal routes", async () => {
    const app = createHarnessApp();
    for (const path of [
      "/api/v1/plugins/demo/http/stream",
      "/api/v1/plugins/demo/http",
      "/internal/tool",
    ]) {
      const response = await app.request(path, {
        headers: { "accept-encoding": "gzip, br" },
      });
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(response.headers.has("content-length")).toBe(false);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(JSON.parse(gunzipSync(bytes).toString("utf8"))).toEqual(
        LARGE_PAYLOAD,
      );
    }
  });

  it("applies to the real app's API routes", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request("/api/v1/system/config", {
        headers: { "accept-encoding": "br, gzip" },
      });
      expect(response.status).toBe(200);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(response.headers.get("content-encoding")).toBe("br");
      expect(
        response.headers
          .get("vary")
          ?.split(",")
          .map((value) => value.trim()),
      ).toContain("Accept-Encoding");
      expect(response.headers.get("content-length")).toBe(String(bytes.length));
      expect(() =>
        JSON.parse(brotliDecompressSync(bytes).toString("utf8")),
      ).not.toThrow();
    });
  });
});
