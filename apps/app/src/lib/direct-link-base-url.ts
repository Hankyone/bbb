let cached: string | null | undefined;

const SERVER_API_PREFIX = "/api/";

export function directLinkBaseUrl(): string | null {
  if (cached === undefined) {
    cached =
      typeof window === "undefined"
        ? null
        : (window.bbDesktop?.directLinkBaseUrl?.() ?? null);
  }
  return cached;
}

function sameOriginServerPath(url: string): string | null {
  if (url.startsWith("/")) {
    return url.startsWith("//") ? null : url;
  }
  const origin = window.location.origin;
  return url.startsWith(`${origin}/`) ? url.slice(origin.length) : null;
}

export function serverRequestUrl(url: string): string {
  const base = directLinkBaseUrl();
  if (base === null) return url;
  const path = sameOriginServerPath(url);
  return path !== null && path.startsWith(SERVER_API_PREFIX)
    ? `${base}${path}`
    : url;
}

export function serverFetchInput(
  input: Parameters<typeof fetch>[0],
): Parameters<typeof fetch>[0] {
  if (typeof input === "string") return serverRequestUrl(input);
  if (input instanceof URL) return serverRequestUrl(input.href);
  return input;
}

export function fetchServer(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  return fetch(serverFetchInput(input), init);
}
