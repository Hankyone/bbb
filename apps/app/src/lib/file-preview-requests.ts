import {
  FILE_PREVIEW_SAMPLE_BYTES,
  buildFilePreview,
  buildFilePreviewFromSample,
  normalizeFilePreviewMimeType,
  type FilePreview,
  type FilePreviewTarget,
} from "@bb/client-core";
import { requestResponse, throwHttpError } from "./api";
import { fetchWithAppSurface } from "./app-surface";
import {
  buildThreadHostFileContentUrl,
  buildThreadStorageRawContentUrl,
} from "./file-content-urls";

const FILE_PREVIEW_SAMPLE_RANGE = `bytes=0-${FILE_PREVIEW_SAMPLE_BYTES - 1}`;
const EMPTY_RANGE_STATUS = 416;
const PARTIAL_CONTENT_STATUS = 206;
const NEVER_COMPRESSED_PATTERN =
  /\.(?:3g2|3gp|avi|avif|gif|heic|heif|jpe?g|m4v|mov|mp4|mpe?g|ogv|png|webm|webp|wmv)$/iu;

const knownTextUrls = new Set<string>();

export function forgetKnownTextFiles(): void {
  knownTextUrls.clear();
}

function parseContentRangeSize(value: string | null): number {
  const size = Number(value?.split("/")[1]);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error("File response has no usable Content-Range size");
  }
  return size;
}

export interface FileVersion {
  version: string | null;
}

const NOT_FOUND_STATUS = 404;

function responseVersion(response: Response): string | undefined {
  return response.headers.get("etag")?.replace(/^W\//u, "");
}

export async function readFileVersion(
  url: string,
  signal?: AbortSignal,
): Promise<FileVersion> {
  const response = await fetchWithAppSurface(url, {
    method: "HEAD",
    cache: "no-store",
    signal,
  });
  if (response.status === NOT_FOUND_STATUS) return { version: null };
  if (!response.ok) await throwHttpError(response);
  const version = responseVersion(response);
  if (version === undefined) throw new Error("File response has no version");
  return { version };
}

export function buildVersionedFileUrl(url: string, version: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}v=${encodeURIComponent(version.replaceAll('"', ""))}`;
}

function responseMimeType(response: Response): string {
  return normalizeFilePreviewMimeType(response.headers.get("content-type"));
}

async function loadWholeFilePreview(
  target: FilePreviewTarget,
  signal: AbortSignal | undefined,
): Promise<FilePreview> {
  const response = await requestResponse(
    fetchWithAppSurface(target.url, {
      method: "GET",
      cache: "no-cache",
      signal,
    }),
  );
  const preview = buildFilePreview({
    ...target,
    contentBytes: new Uint8Array(await response.arrayBuffer()),
    mimeType: responseMimeType(response),
    version: responseVersion(response),
  });
  if (preview.kind === "text") knownTextUrls.add(target.url);
  else knownTextUrls.delete(target.url);
  return preview;
}

export async function loadFilePreview(
  target: FilePreviewTarget,
  signal?: AbortSignal,
): Promise<FilePreview> {
  if (knownTextUrls.has(target.url)) {
    return loadWholeFilePreview(target, signal);
  }
  const sample = await fetchWithAppSurface(target.url, {
    method: "GET",
    cache: NEVER_COMPRESSED_PATTERN.test(target.path) ? "no-cache" : "no-store",
    headers: { range: FILE_PREVIEW_SAMPLE_RANGE },
    signal,
  });
  if (sample.status === EMPTY_RANGE_STATUS) {
    return buildFilePreview({
      ...target,
      contentBytes: new Uint8Array(),
      mimeType: responseMimeType(sample),
      version: responseVersion(sample),
    });
  }
  if (!sample.ok) {
    await throwHttpError(sample);
  }
  const sampleBytes = new Uint8Array(await sample.arrayBuffer());
  const sizeBytes =
    sample.status === PARTIAL_CONTENT_STATUS
      ? parseContentRangeSize(sample.headers.get("content-range"))
      : sampleBytes.byteLength;
  const mimeType = responseMimeType(sample);
  const version = responseVersion(sample);
  if (sampleBytes.byteLength >= sizeBytes) {
    return buildFilePreview({
      ...target,
      contentBytes: sampleBytes,
      mimeType,
      version,
    });
  }
  const samplePreview = buildFilePreviewFromSample({
    ...target,
    mimeType,
    sampleBytes,
    sizeBytes,
    version,
  });
  if (samplePreview !== null) {
    return samplePreview;
  }
  return loadWholeFilePreview(target, signal);
}

export async function getThreadStorageFilePreview(
  id: string,
  path: string,
  signal?: AbortSignal,
): Promise<FilePreview> {
  return loadFilePreview(
    {
      path,
      url: buildThreadStorageRawContentUrl(id, path),
    },
    signal,
  );
}

export async function getThreadHostFilePreview(
  id: string,
  path: string,
  signal?: AbortSignal,
): Promise<FilePreview> {
  return loadFilePreview(
    {
      name: path.split("/").at(-1),
      path,
      url: buildThreadHostFileContentUrl(id, path),
    },
    signal,
  );
}
