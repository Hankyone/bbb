import { readFileSync } from "node:fs";
import { extname } from "node:path";

const INLINE_TEXT_ATTACHMENT_LIMIT_BYTES = 256 * 1024;

const TEXT_ATTACHMENT_MIME_TYPES = new Set([
  "application/javascript",
  "application/json",
  "application/toml",
  "application/xml",
  "application/x-yaml",
  "application/yaml",
]);

const TEXT_ATTACHMENT_EXTENSIONS = new Set([
  ".csv",
  ".htm",
  ".html",
  ".json",
  ".markdown",
  ".md",
  ".toml",
  ".tsv",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
]);

interface LocalFilePromptInput {
  mimeType?: string;
  name?: string;
  path: string;
  sizeBytes?: number;
}

function isInlineableTextAttachment(file: LocalFilePromptInput): boolean {
  const mime = file.mimeType?.toLowerCase();
  if (mime) {
    if (mime.startsWith("text/")) return true;
    if (TEXT_ATTACHMENT_MIME_TYPES.has(mime)) return true;
    if (mime.endsWith("+json") || mime.endsWith("+xml")) return true;
  }
  return TEXT_ATTACHMENT_EXTENSIONS.has(extname(file.path).toLowerCase());
}

function localFileAttachmentMarker(file: LocalFilePromptInput): string {
  const namePart = file.name && file.name.length > 0 ? ` "${file.name}"` : "";
  const details: string[] = [];
  if (file.mimeType) details.push(file.mimeType);
  if (file.sizeBytes !== undefined) details.push(`${file.sizeBytes} bytes`);
  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  return `[Attached file${namePart}${suffix}. It is on disk at ${file.path}. Use the Read tool to view it.]`;
}

function readInlineableTextAttachment(filePath: string): string | undefined {
  try {
    const bytes = readFileSync(filePath);
    if (bytes.byteLength > INLINE_TEXT_ATTACHMENT_LIMIT_BYTES) {
      return undefined;
    }
    if (bytes.includes(0)) {
      return undefined;
    }
    return bytes.toString("utf8");
  } catch {
    return undefined;
  }
}

export function localFilePromptChunk(file: LocalFilePromptInput): string {
  if (isInlineableTextAttachment(file)) {
    const contents = readInlineableTextAttachment(file.path);
    if (contents !== undefined) {
      const label = file.name && file.name.length > 0 ? file.name : file.path;
      return `Attached file "${label}":\n\n${contents}`;
    }
  }
  return localFileAttachmentMarker(file);
}
