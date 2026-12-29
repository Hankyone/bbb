import type { ProjectLocation } from "./contract";

export interface LocationAction {
  kind: "commit" | "merge" | "publish" | "push" | "pull";
  count: number;
}

export function locationAction(
  location: ProjectLocation,
): LocationAction | null {
  if (location.git !== "ok") return null;
  if (location.dirty > 0) return { kind: "commit", count: location.dirty };
  if (location.ahead > 0 && location.behind > 0)
    return { kind: "merge", count: location.behind };
  if (!location.upstream)
    return location.remote && location.branch && location.branch !== "detached"
      ? { kind: "publish", count: 0 }
      : null;
  if (location.ahead > 0) return { kind: "push", count: location.ahead };
  if (location.behind > 0) return { kind: "pull", count: location.behind };
  return null;
}

export function remoteLabel(remote: string | null): string {
  return remote && /github\.com/i.test(remote) ? "GitHub" : "the remote";
}

export function needsSync(location: ProjectLocation): boolean {
  const action = locationAction(location);
  return !location.offline && action !== null && action.kind !== "merge";
}
