import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  encodeJsonTextDelta,
  JSON_TEXT_DELTA_CONTENT_TYPE,
} from "@bb/server-contract";
import { fetchRevalidated, forgetRevalidatedBodies } from "./revalidated-fetch";

const init: RequestInit = { cache: "no-store" };
let body: { rows: string };
const requests: { url: string; etag: string | null }[] = [];

function etagOf(text: string): string {
  return `W/"${text.length}-${text.slice(9, 20)}"`;
}

describe("fetchRevalidated", () => {
  beforeEach(() => {
    forgetRevalidatedBodies();
    requests.length = 0;
    body = { rows: "first" };
    vi.stubGlobal(
      "fetch",
      async (url: string, request: RequestInit): Promise<Response> => {
        const seen = new Headers(request.headers).get("if-none-match");
        requests.push({ url, etag: seen });
        const text = JSON.stringify(body);
        const etag = etagOf(text);
        return seen === etag
          ? new Response(null, { status: 304, headers: { etag } })
          : new Response(text, {
              headers: { "content-type": "application/json", etag },
            });
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function read(url = "/api/v1/a", request = init): Promise<unknown> {
    const response = await fetchRevalidated(url, request);
    expect(response.status).toBe(200);
    const value: unknown = await response.json();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return value;
  }

  it("reuses the held body on a 304 and replaces it once it changes", async () => {
    expect(await read()).toEqual({ rows: "first" });
    expect(await read()).toEqual({ rows: "first" });
    body = { rows: "second" };
    expect(await read()).toEqual({ rows: "second" });
    expect(await read()).toEqual({ rows: "second" });
    expect(requests.map(({ etag }) => etag !== null)).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  it("rebuilds a changed body from a delta and asks again when it does not fit", async () => {
    let base = "";
    let deltas = 0;
    let spoil = false;
    vi.stubGlobal(
      "fetch",
      async (_url: string, request: RequestInit): Promise<Response> => {
        const headers = new Headers(request.headers);
        const text = JSON.stringify(body);
        const etag = etagOf(text);
        const known = headers.has("if-none-match");
        const takesDelta = headers
          .get("accept")
          ?.includes(JSON_TEXT_DELTA_CONTENT_TYPE);
        const previous = base;
        base = text;
        if (!known || !takesDelta) {
          return new Response(text, {
            headers: { "content-type": "application/json", etag },
          });
        }
        deltas += 1;
        const delta = encodeJsonTextDelta(previous, text);
        return new Response(
          JSON.stringify(spoil ? { ...delta, length: 1 } : delta),
          { headers: { "content-type": JSON_TEXT_DELTA_CONTENT_TYPE, etag } },
        );
      },
    );
    expect(await read()).toEqual({ rows: "first" });
    body = { rows: "second" };
    expect(await read()).toEqual({ rows: "second" });
    expect(deltas).toBe(1);
    spoil = true;
    body = { rows: "third" };
    expect(await read()).toEqual({ rows: "third" });
    expect(deltas).toBe(2);
  });

  it("keeps URLs apart and leaves writes and other cache modes alone", async () => {
    await read("/api/v1/a");
    await read("/api/v1/b");
    await read("/api/v1/a", { ...init, method: "POST" });
    await read("/api/v1/a", { cache: "default" });
    expect(requests.every(({ etag }) => etag === null)).toBe(true);
  });

  it("drops the oldest bodies once it holds too much", async () => {
    body = { rows: "x".repeat(900_000) };
    for (const name of ["a", "b", "c", "d", "e"]) await read(`/api/v1/${name}`);
    await read("/api/v1/a");
    await read("/api/v1/e");
    expect(requests.slice(-2).map(({ etag }) => etag !== null)).toEqual([
      false,
      true,
    ]);
  });
});
