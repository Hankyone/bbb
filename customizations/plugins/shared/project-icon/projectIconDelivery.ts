import { createHash } from "node:crypto";

export const INLINE_ICON_MAX_LENGTH = 8 * 1024;
export const PROJECT_ICON_ROUTE = "/icon";

const DATA_URI = /^data:([^;,]+)(?:;charset=[^;,]+)?(;base64)?,/i;

function iconVersion(dataUri: string): string {
  return createHash("sha256").update(dataUri).digest("base64url").slice(0, 16);
}

export function projectIconSrc(
  pluginId: string,
  projectId: string,
  dataUri: string | null,
): string | null {
  if (
    dataUri === null ||
    dataUri.length <= INLINE_ICON_MAX_LENGTH ||
    !DATA_URI.test(dataUri)
  ) {
    return dataUri;
  }
  const query = new URLSearchParams({
    projectId,
    v: iconVersion(dataUri),
  });
  return `/api/v1/plugins/${encodeURIComponent(pluginId)}/http${PROJECT_ICON_ROUTE}?${query}`;
}

export function projectIconResponse(
  dataUri: string | null,
  requestedVersion: string | undefined,
): Response {
  const match = dataUri === null ? null : DATA_URI.exec(dataUri);
  if (!dataUri || !match) return new Response(null, { status: 404 });
  const payload = dataUri.slice(match[0].length);
  const bytes = match[2]
    ? Buffer.from(payload, "base64")
    : Buffer.from(decodeURIComponent(payload), "utf8");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": match[1]!,
      "cache-control":
        requestedVersion === iconVersion(dataUri)
          ? "private, max-age=31536000, immutable"
          : "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}
