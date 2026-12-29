import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import {
  brotliCompress,
  constants as zlibConstants,
  gzip as gzipCompress,
} from "node:zlib";
import {
  encodeJsonTextDelta,
  JSON_TEXT_DELTA_CONTENT_TYPE,
} from "@bb/server-contract";
import type { Context, MiddlewareHandler, Next } from "hono";
import { rankAcceptedAssetEncodings } from "./asset-content-encoding.js";
import { requestMatchesEntityTag } from "./services/files/entity-tag.js";

const brotliCompressAsync = promisify(brotliCompress);
const gzipCompressAsync = promisify(gzipCompress);

const API_RESPONSE_COMPRESSION_MIN_BYTES = 1_024;

const API_BROTLI_QUALITY = 4;

const API_RESPONSE_ENCODINGS = [
  {
    encoding: "br",
    compress: (bytes: Buffer) =>
      brotliCompressAsync(bytes, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: API_BROTLI_QUALITY,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
        },
      }),
  },
  {
    encoding: "gzip",
    compress: (bytes: Buffer) => gzipCompressAsync(bytes),
  },
] as const;

const BUFFERED_API_JSON_PATH_PATTERN =
  /^\/api\/v1\/(?!plugins\/[^/]+\/http(?:\/|$))/u;
const NO_TRANSFORM_PATTERN = /(?:^|,)\s*no-transform\s*(?:,|$)/iu;

function isBufferedApiJsonResponse(context: Context): boolean {
  if (context.req.method === "HEAD") {
    return false;
  }
  if (!BUFFERED_API_JSON_PATH_PATTERN.test(context.req.path)) {
    return false;
  }
  const response = context.res;
  if (response.body === null || response.status === 204) {
    return false;
  }
  const headers = response.headers;
  if (headers.has("content-encoding") || headers.has("transfer-encoding")) {
    return false;
  }
  const contentType = headers.get("content-type");
  if (contentType === null || !/^application\/json\b/iu.test(contentType)) {
    return false;
  }
  const cacheControl = headers.get("cache-control");
  return cacheControl === null || !NO_TRANSFORM_PATTERN.test(cacheControl);
}

function appendVaryAcceptEncoding(headers: Headers): void {
  const existing = headers.get("vary");
  if (
    existing !== null &&
    existing
      .split(",")
      .some((value) => value.trim().toLowerCase() === "accept-encoding")
  ) {
    return;
  }
  headers.append("vary", "Accept-Encoding");
}

const DELTA_BODY_MIN_BYTES = 4 * 1024;
const DELTA_BODY_MAX_BYTES = 1024 * 1024;
const DELTA_HELD_MAX_CHARS = 2 * 1024 * 1024;

class RecentBodies {
  private readonly texts = new Map<string, string>();
  private chars = 0;

  get(etag: string): string | undefined {
    return this.texts.get(etag);
  }

  hold(etag: string, text: string): void {
    this.drop(etag);
    this.texts.set(etag, text);
    this.chars += text.length;
    for (const oldest of this.texts.keys()) {
      if (this.chars <= DELTA_HELD_MAX_CHARS) break;
      this.drop(oldest);
    }
  }

  private drop(etag: string): void {
    this.chars -= this.texts.get(etag)?.length ?? 0;
    this.texts.delete(etag);
  }
}

function deltaFor(
  context: Context,
  bytes: Buffer,
  etag: string,
  recentBodies: RecentBodies,
): Buffer | null {
  if (
    bytes.length < DELTA_BODY_MIN_BYTES ||
    bytes.length > DELTA_BODY_MAX_BYTES ||
    context.req.header("accept")?.includes(JSON_TEXT_DELTA_CONTENT_TYPE) !==
      true
  ) {
    return null;
  }
  const text = bytes.toString("utf8");
  const base = recentBodies.get(context.req.header("if-none-match") ?? "");
  recentBodies.hold(etag, text);
  if (base === undefined) return null;
  const delta = Buffer.from(JSON.stringify(encodeJsonTextDelta(base, text)));
  return delta.length < bytes.length / 2 ? delta : null;
}

function entityTagFor(context: Context, bytes: Buffer): string | null {
  const { headers, status } = context.res;
  if (
    context.req.method !== "GET" ||
    status !== 200 ||
    bytes.length < API_RESPONSE_COMPRESSION_MIN_BYTES ||
    headers.has("etag") ||
    headers.has("cache-control") ||
    headers.has("set-cookie")
  ) {
    return null;
  }
  return `W/"${createHash("sha256").update(bytes).digest("base64url").slice(0, 27)}"`;
}

async function compressBufferedApiJsonResponse(
  context: Context,
  recentBodies: RecentBodies,
): Promise<void> {
  const original = context.res;
  let bytes: Buffer = Buffer.from(await original.arrayBuffer());
  const etag = entityTagFor(context, bytes);
  if (
    etag !== null &&
    requestMatchesEntityTag(context.req.header("if-none-match"), etag)
  ) {
    const headers = new Headers(original.headers);
    headers.delete("content-type");
    headers.delete("content-length");
    headers.set("etag", etag);
    appendVaryAcceptEncoding(headers);
    context.res = new Response(null, { headers, status: 304 });
    return;
  }
  const delta =
    etag === null ? null : deltaFor(context, bytes, etag, recentBodies);
  if (delta !== null) bytes = delta;
  let body: Uint8Array<ArrayBuffer> = new Uint8Array(bytes);
  let contentEncoding: string | null = null;
  const compressible = bytes.length >= API_RESPONSE_COMPRESSION_MIN_BYTES;
  if (compressible) {
    const candidate = rankAcceptedAssetEncodings(
      context.req.header("accept-encoding"),
      API_RESPONSE_ENCODINGS,
    )[0];
    if (candidate !== undefined) {
      body = new Uint8Array(await candidate.compress(bytes));
      contentEncoding = candidate.encoding;
    }
  }

  context.res = new Response(body, {
    headers: original.headers,
    status: original.status,
    statusText: original.statusText,
  });
  const headers = context.res.headers;
  headers.set("content-length", String(body.byteLength));
  if (etag !== null) {
    headers.set("etag", etag);
  }
  if (delta !== null) {
    headers.set("content-type", JSON_TEXT_DELTA_CONTENT_TYPE);
  }
  if (compressible) {
    appendVaryAcceptEncoding(headers);
  }
  if (contentEncoding !== null) {
    headers.set("content-encoding", contentEncoding);
  }
}

export function apiJsonCompression(): MiddlewareHandler {
  const recentBodies = new RecentBodies();
  return async (context: Context, next: Next) => {
    await next();
    if (!isBufferedApiJsonResponse(context)) {
      return;
    }
    await compressBufferedApiJsonResponse(context, recentBodies);
  };
}
