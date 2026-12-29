import { createHash, randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import {
  LOCAL_FILE_GRANT_CONTENT_TYPE,
  LOCAL_FILE_READER_HEADER,
  formatLocalFileReader,
  localFileGrantSchema,
  type LocalFileGrant,
} from "@bb/server-contract";
import type { HeaderPair } from "@bb/tunnel-contract";

const FILE_ROUTE_PATTERN =
  /^\/api\/v1\/(?:hosts|threads|environments|projects|file-previews)\/[^?]*\//u;
const GRANT_MAX_BYTES = 64 * 1024;

export interface OpenLocalFileArgs {
  key: string;
  length: number;
  offset: number;
  signal: AbortSignal;
  ticket: string;
}

export interface LocalFileSource {
  hostId: string;
  open(args: OpenLocalFileArgs): Promise<Readable>;
}

export interface LocalFileOffer {
  header: HeaderPair;
  key: string;
  source: LocalFileSource;
}

export function offerLocalFile(
  source: LocalFileSource | null,
  method: string | undefined,
  path: string,
): LocalFileOffer | null {
  if (source === null || method !== "GET" || !FILE_ROUTE_PATTERN.test(path)) {
    return null;
  }
  const key = randomBytes(32).toString("hex");
  return {
    header: [
      LOCAL_FILE_READER_HEADER,
      formatLocalFileReader({
        hostId: source.hostId,
        keyHash: createHash("sha256").update(key).digest("hex"),
      }),
    ],
    key,
    source,
  };
}

export function isLocalFileGrant(contentType: unknown): boolean {
  return contentType === LOCAL_FILE_GRANT_CONTENT_TYPE;
}

export async function readLocalFileGrant(
  body: Readable,
): Promise<LocalFileGrant | null> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of body) {
      const piece = Buffer.from(chunk as Uint8Array);
      bytes += piece.byteLength;
      if (bytes > GRANT_MAX_BYTES) return null;
      chunks.push(piece);
    }
    return localFileGrantSchema.parse(
      JSON.parse(Buffer.concat(chunks).toString("utf8")),
    );
  } catch {
    return null;
  }
}
