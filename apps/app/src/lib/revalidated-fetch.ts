import {
  applyJsonTextDelta,
  JSON_TEXT_DELTA_CONTENT_TYPE,
} from "@bb/server-contract";
import { fetchServer } from "@/lib/direct-link-base-url";

const MAX_HELD_CHARS = 4 * 1024 * 1024;

interface HeldBody {
  contentType: string;
  etag: string;
  text: string;
}

const heldBodies = new Map<string, HeldBody>();
let heldChars = 0;

function drop(url: string): void {
  const held = heldBodies.get(url);
  if (held === undefined) return;
  heldBodies.delete(url);
  heldChars -= held.text.length;
}

function hold(url: string, body: HeldBody): void {
  drop(url);
  if (body.text.length > MAX_HELD_CHARS / 4) return;
  heldBodies.set(url, body);
  heldChars += body.text.length;
  for (const oldest of heldBodies.keys()) {
    if (heldChars <= MAX_HELD_CHARS) break;
    drop(oldest);
  }
}

function revalidatableUrl(
  input: Parameters<typeof fetch>[0],
  init: RequestInit,
): string | null {
  if (init.method !== undefined && init.method.toUpperCase() !== "GET") {
    return null;
  }
  if (init.cache !== "no-store") return null;
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : null;
}

function heldResponse({ contentType, etag, text }: HeldBody): Response {
  return new Response(text, { headers: { "content-type": contentType, etag } });
}

export async function fetchRevalidated(
  input: Parameters<typeof fetch>[0],
  init: RequestInit = {},
): Promise<Response> {
  const url = revalidatableUrl(input, init);
  const headers = new Headers(init.headers);
  if (url === null || headers.has("range") || headers.has("if-none-match")) {
    return fetchServer(input, init);
  }
  const held = heldBodies.get(url);
  if (!headers.has("accept")) {
    headers.set("accept", `application/json, ${JSON_TEXT_DELTA_CONTENT_TYPE}`);
  }
  if (held !== undefined) headers.set("if-none-match", held.etag);
  const response = await fetchServer(input, { ...init, headers });
  if (held !== undefined && response.status === 304) {
    hold(url, held);
    return heldResponse(held);
  }
  const etag = response.headers.get("etag");
  const contentType = response.headers.get("content-type");
  if (
    held !== undefined &&
    etag !== null &&
    contentType === JSON_TEXT_DELTA_CONTENT_TYPE
  ) {
    const delta: unknown = await response.json();
    try {
      const text = applyJsonTextDelta(held.text, delta);
      const next = { contentType: held.contentType, etag, text };
      hold(url, next);
      return heldResponse(next);
    } catch {
      drop(url);
      return fetchRevalidated(input, init);
    }
  }
  if (
    response.status === 200 &&
    etag !== null &&
    contentType?.startsWith("application/json") === true
  ) {
    void response
      .clone()
      .text()
      .then((text) => hold(url, { contentType, etag, text }))
      .catch(() => undefined);
  }
  return response;
}

export function forgetRevalidatedBodies(): void {
  heldBodies.clear();
  heldChars = 0;
}
