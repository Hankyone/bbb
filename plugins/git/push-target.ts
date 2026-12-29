import type { WorkspaceStatus } from "./contract.js";

export type WorkspacePushTarget =
  | { kind: "upstream"; aheadCount: number }
  | { kind: "publish"; remote: string; aheadCount: number };

const PREFERRED_PUBLISH_REMOTE = "origin";

function resolvePublishRemote(remotes: string[]): string | null {
  if (remotes.includes(PREFERRED_PUBLISH_REMOTE)) {
    return PREFERRED_PUBLISH_REMOTE;
  }
  return remotes.length === 1 ? (remotes[0] ?? null) : null;
}

export function resolveWorkspacePushTarget(
  status: WorkspaceStatus,
): WorkspacePushTarget | null {
  if (status.checkout.kind !== "branch") {
    return null;
  }
  const { upstream } = status.branch;
  if (upstream) {
    return !upstream.gone && upstream.aheadCount > 0
      ? { kind: "upstream", aheadCount: upstream.aheadCount }
      : null;
  }
  if (status.branch.currentBranch === status.branch.defaultBranch) {
    return null;
  }
  const aheadCount = status.mergeBase?.aheadCount ?? 0;
  const remote = resolvePublishRemote(status.branch.remotes);
  return remote && aheadCount > 0
    ? { kind: "publish", remote, aheadCount }
    : null;
}
