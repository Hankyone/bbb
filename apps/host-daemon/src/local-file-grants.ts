import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  LOCAL_FILE_KEY_HEADER,
  LOCAL_FILE_PATH_PREFIX,
} from "@bb/host-daemon-contract";
import { openFileAtRevision } from "./command-handlers/file-read.js";

const GRANT_LIFETIME_MS = 10_000;
const GRANTS_MAX = 256;
const RANGE_PATTERN = /^bytes=(\d{1,16})-(\d{1,16})$/u;

export interface LocalFileGrantRequest {
  keyHash: string;
  path: string;
  revision: string;
  rootPath: string;
  sizeBytes: number;
}

interface PendingGrant extends LocalFileGrantRequest {
  expiresAtMs: number;
}

function keyMatches(key: unknown, keyHash: string): boolean {
  if (typeof key !== "string") return false;
  return timingSafeEqual(
    createHash("sha256").update(key).digest(),
    Buffer.from(keyHash, "hex"),
  );
}

function requestedRange(
  value: string | undefined,
  sizeBytes: number,
): { offset: number; length: number } | null {
  const match = RANGE_PATTERN.exec(value ?? "");
  if (match === null) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start > end || end >= sizeBytes
    ? null
    : { offset: start, length: end - start + 1 };
}

async function* withFirst(
  first: Uint8Array,
  rest: AsyncGenerator<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  yield first;
  yield* rest;
}

export class LocalFileGrants {
  private readonly pending = new Map<string, PendingGrant>();
  private readonly responses = new Set<ServerResponse>();

  issue(request: LocalFileGrantRequest): string {
    const now = Date.now();
    for (const [ticket, grant] of this.pending) {
      if (grant.expiresAtMs <= now || this.pending.size >= GRANTS_MAX) {
        this.pending.delete(ticket);
      }
    }
    const ticket = randomBytes(32).toString("hex");
    this.pending.set(ticket, {
      ...request,
      expiresAtMs: now + GRANT_LIFETIME_MS,
    });
    return ticket;
  }

  revokeAll(): void {
    this.pending.clear();
    for (const response of this.responses) response.destroy();
  }

  async serve(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const grant = this.take(request);
    const range =
      grant === null
        ? null
        : requestedRange(request.headers.range, grant.sizeBytes);
    if (grant === null || range === null) {
      response.writeHead(404).end();
      return;
    }
    this.responses.add(response);
    response.once("close", () => this.responses.delete(response));
    const file = await openFileAtRevision(grant).catch(() => null);
    if (file === null) {
      response.writeHead(409).end();
      return;
    }
    try {
      const pieces = file.read(range.offset, range.length);
      const first = await pieces.next().catch(() => null);
      if (first === null || first.done === true || response.destroyed) {
        if (!response.destroyed) response.writeHead(409).end();
        return;
      }
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-length": String(range.length),
        "content-type": "application/octet-stream",
        "x-content-type-options": "nosniff",
      });
      await pipeline(Readable.from(withFirst(first.value, pieces)), response);
    } catch {
      response.destroy();
    } finally {
      await file.close();
    }
  }

  private take(request: IncomingMessage): PendingGrant | null {
    if (request.method !== "GET") return null;
    const ticket = request.url?.startsWith(LOCAL_FILE_PATH_PREFIX)
      ? request.url.slice(LOCAL_FILE_PATH_PREFIX.length)
      : "";
    const grant = this.pending.get(ticket);
    if (grant === undefined) return null;
    this.pending.delete(ticket);
    return grant.expiresAtMs > Date.now() &&
      keyMatches(request.headers[LOCAL_FILE_KEY_HEADER], grant.keyHash)
      ? grant
      : null;
  }
}
