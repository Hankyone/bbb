import {
  HOST_FILE_CHUNK_MAX_BYTES,
  type HostDaemonOnlineRpcResultByType,
} from "@bb/host-daemon-contract";
import {
  LOCAL_FILE_GRANT_CONTENT_TYPE,
  LOCAL_FILE_READER_HEADER,
  parseLocalFileReader,
  type LocalFileGrant,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { callHostRetryableOnlineRpc } from "./online-rpc.js";
import { remapDaemonFileRouteError } from "./daemon-file-response.js";
import {
  createFileStreamResponse,
  planFileResponse,
  type FileResponseSource,
} from "../files/file-stream-response.js";
import { parseSingleByteRange } from "../files/file-byte-range.js";
import {
  asksForHtmlPreviewScroll,
  isHtml,
  withHtmlPreviewScroll,
} from "./html-preview-scroll.js";

type FileChunk = HostDaemonOnlineRpcResultByType["host.read_file_chunk"];
type FileMetadata = Omit<FileChunk, "content" | "offset">;

const DAEMON_FILE_CHUNKS_IN_FLIGHT = 16;
const DAEMON_FILE_ENTITY_TAG_PATTERN = /^(?:W\/)?"file-([a-f0-9]{64})"$/u;
const KNOWN_REVISIONS_MAX = 16;

type ReadChunk = (
  offset: number,
  length: number,
  revision: string | null,
  signal: AbortSignal,
) => Promise<FileChunk>;

function knownRevisions(request: Request): string[] {
  const revisions = (request.headers.get("if-none-match") ?? "")
    .split(",")
    .map((tag) => DAEMON_FILE_ENTITY_TAG_PATTERN.exec(tag.trim())?.[1])
    .filter((revision) => revision !== undefined);
  return [...new Set(revisions)].slice(0, KNOWN_REVISIONS_MAX);
}

function firstReadLength(request: Request): number {
  if (
    request.method === "HEAD" ||
    request.headers.get("if-none-match")?.trim() === "*"
  ) {
    return 0;
  }
  const range = request.headers.get("range");
  if (range === null) {
    return HOST_FILE_CHUNK_MAX_BYTES;
  }
  const parsed = parseSingleByteRange(range, Number.MAX_SAFE_INTEGER);
  return parsed === undefined ||
    (parsed !== "unsatisfiable" && parsed.start === 0)
    ? HOST_FILE_CHUNK_MAX_BYTES
    : 0;
}

interface DaemonFileTarget {
  hostId: string;
  path: string;
  rootPath: string;
}

async function grantLocalRead(
  deps: LoggedWorkSessionDeps,
  target: DaemonFileTarget,
  request: Request,
  prepareHeaders: (metadata: FileMetadata) => Headers,
): Promise<Response | null> {
  const reader = parseLocalFileReader(
    request.headers.get(LOCAL_FILE_READER_HEADER),
  );
  if (request.method !== "GET" || reader?.hostId !== target.hostId) return null;
  const file = await callHostRetryableOnlineRpc(deps, {
    hostId: target.hostId,
    signal: request.signal,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.grant_local_file",
      path: target.path,
      rootPath: target.rootPath,
      knownRevisions: knownRevisions(request),
      keyHash: reader.keyHash,
    },
  }).catch(() => null);
  request.signal.throwIfAborted();
  if (file === null) return null;
  const headers = withDaemonFileDefaults(prepareHeaders(file), file);
  const plan = planFileResponse({
    source: daemonFileIdentity(file),
    request,
    headers,
  });
  if (plan instanceof Response) return plan;
  if (file.ticket === null) return null;
  const grant: LocalFileGrant = {
    ticket: file.ticket,
    status: plan.status,
    headers: [...headers],
    offset: plan.start,
    length: plan.end - plan.start + 1,
  };
  return new Response(JSON.stringify(grant), {
    headers: {
      "cache-control": "no-store, no-transform",
      "content-type": LOCAL_FILE_GRANT_CONTENT_TYPE,
    },
  });
}

export async function serveDaemonFileStream(
  deps: LoggedWorkSessionDeps,
  target: DaemonFileTarget,
  request: Request,
  prepareHeaders: (metadata: FileMetadata) => Headers,
): Promise<Response> {
  const local = asksForHtmlPreviewScroll(request)
    ? null
    : await grantLocalRead(deps, target, request, prepareHeaders);
  if (local !== null) return local;
  const readChunk = (
    chunk: {
      offset: number;
      length: number;
      revision: string | null;
      knownRevisions: string[];
    },
    signal: AbortSignal,
  ) =>
    callHostRetryableOnlineRpc(deps, {
      hostId: target.hostId,
      signal,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.read_file_chunk",
        path: target.path,
        rootPath: target.rootPath,
        ...chunk,
      },
    });
  const read: ReadChunk = (offset, length, revision, signal) =>
    readChunk({ offset, length, revision, knownRevisions: [] }, signal);
  try {
    const first = await readChunk(
      {
        offset: 0,
        length: firstReadLength(request),
        revision: null,
        knownRevisions: knownRevisions(request),
      },
      request.signal,
    );
    return await createDaemonFileStreamResponse(
      first,
      read,
      request,
      prepareHeaders(first),
    );
  } catch (error) {
    if (error instanceof ApiError && error.body.code === "file_changed") {
      throw new ApiError(
        409,
        "file_changed",
        "File changed during read; retry the request",
        true,
      );
    }
    return remapDaemonFileRouteError(error);
  }
}

function withDaemonFileDefaults(
  headers: Headers,
  metadata: FileMetadata,
): Headers {
  if (!headers.has("content-type"))
    headers.set(
      "content-type",
      metadata.mimeType ?? "application/octet-stream",
    );
  if (!headers.has("cache-control"))
    headers.set("cache-control", "private, no-cache");
  return headers;
}

function daemonFileIdentity(metadata: FileMetadata) {
  return {
    sizeBytes: metadata.sizeBytes,
    entityTag: `"file-${metadata.revision}"`,
    lastModified: new Date(metadata.modifiedAtMs).toUTCString(),
  };
}

export async function createDaemonFileStreamResponse(
  metadata: FileChunk,
  read: ReadChunk,
  request: Request,
  headers = new Headers(),
): Promise<Response> {
  const responseHeaders = withDaemonFileDefaults(headers, metadata);
  const source = createDaemonFileSource(metadata, read);
  return createFileStreamResponse({
    request,
    headers: responseHeaders,
    source:
      asksForHtmlPreviewScroll(request) && isHtml(responseHeaders)
        ? withHtmlPreviewScroll(source)
        : source,
  });
}

export function createDaemonFileSource(
  metadata: FileChunk,
  read: ReadChunk,
): FileResponseSource {
  return {
    ...daemonFileIdentity(metadata),
    async open(signal) {
      let firstChunk: Uint8Array | null = metadata.content;
      return {
        maxChunkBytes: HOST_FILE_CHUNK_MAX_BYTES,
        maxChunksInFlight: DAEMON_FILE_CHUNKS_IN_FLIGHT,
        async read(offset, length) {
          const prefetched = firstChunk;
          firstChunk = null;
          if (
            prefetched !== null &&
            metadata.offset === offset &&
            length <= prefetched.byteLength
          ) {
            return prefetched.subarray(0, length);
          }
          const chunk = await read(offset, length, metadata.revision, signal);
          if (
            chunk.revision !== metadata.revision ||
            chunk.sizeBytes !== metadata.sizeBytes ||
            chunk.offset !== offset
          ) {
            throw new ApiError(
              409,
              "file_changed",
              "File changed or returned an incomplete chunk",
              true,
            );
          }
          return chunk.content;
        },
        async close() {},
      };
    },
  };
}
