import type { Host } from "@bb/domain";

export function machineAttentionIssue(
  host: Host,
): { key: string; label: string; offline: boolean } | null {
  if (host.type === "ephemeral") return null;
  if (
    host.lifecycle.phase === "removing" &&
    host.lifecycle.teardown?.status === "failed"
  ) {
    return {
      key: JSON.stringify([
        host.id,
        "cleanup-failed",
        host.lifecycle.teardown.attempt,
        host.lifecycle.message,
      ]),
      label: `${host.name} cleanup failed`,
      offline: false,
    };
  }
  if (
    host.lifecycle.phase !== "active" ||
    host.status === "connected" ||
    !host.warnWhenOffline
  ) {
    return null;
  }
  return {
    key: JSON.stringify([host.id, "offline", host.lastSeenAt]),
    label: `${host.name} is offline`,
    offline: true,
  };
}
