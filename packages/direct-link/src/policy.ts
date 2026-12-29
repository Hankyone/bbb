import type { TunnelStreamRequest } from "@bb/tunnel-client";

export type DirectLinkAuthKind = "session" | "machine";

function isHostManagementMutation(method: string, pathname: string): boolean {
  if (method === "POST" && pathname === "/internal/hosts/enroll-key") {
    return true;
  }
  if (method === "POST" && pathname === "/api/v1/hosts/join-codes") {
    return true;
  }
  if (
    method === "PATCH" &&
    /^\/api\/v1\/hosts\/[^/]+\/permission-ceiling$/u.test(pathname)
  ) {
    return true;
  }
  return (
    (method === "PATCH" || method === "DELETE") &&
    /^\/api\/v1\/hosts\/[^/]+$/u.test(pathname)
  );
}

export function directLinkRequestAllowed(
  kind: DirectLinkAuthKind,
  request: TunnelStreamRequest,
): boolean {
  const pathname = new URL(request.path, "http://bb.invalid").pathname;
  if (pathname.startsWith("/__")) return false;
  if (kind === "session") return !pathname.startsWith("/internal");
  const isMachinePath =
    pathname.startsWith("/internal") ||
    pathname === "/api/v1" ||
    pathname.startsWith("/api/v1/");
  return (
    isMachinePath &&
    !isHostManagementMutation(request.method.toUpperCase(), pathname)
  );
}
