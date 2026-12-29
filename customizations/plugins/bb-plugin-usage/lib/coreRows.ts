import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { UsageRow } from "./contract";

type CoreUsage = Awaited<ReturnType<BbPluginApi["sdk"]["system"]["usageLimits"]>>;

export function coreRows(
  response: CoreUsage,
  values: { cursorCopy: string; claudeSubscription: string },
  now = Date.now(),
): UsageRow[] {
  const providers = [
    ["codex", "codex", "Codex"],
    ["claude-code", "claude-code", "Claude Code"],
    ["cursor-ide", "acp-cursor", values.cursorCopy],
  ] as const;
  return providers.map(([providerId, apiId, label]): UsageRow => {
    const item = response[apiId];
    const base: UsageRow = {
      providerId, label, account: null, source: `bb usageLimits · ${apiId}`, status: "error",
      planLabel: null, windows: [], message: null, stale: false,
      refreshing: false, fetchedAt: now, promoModels: [],
    };
    if (providerId === "claude-code" && values.claudeSubscription === "No subscription") {
      return { ...base, status: "no_subscription", message: "No subscription · set in Usage settings." };
    }
    if (!item) return { ...base, status: "not_installed", message: "Usage provider is not available on this machine." };
    if (item.status !== "ok") {
      return {
        ...base, status: item.status,
        planLabel: item.status === "error" ? item.planLabel : null,
        message: item.status === "error" ? item.message : null,
      };
    }
    if (providerId === "cursor-ide" && item.planLabel?.toLowerCase() === "free") {
      return { ...base, status: "no_subscription", planLabel: item.planLabel, message: "No subscription · Free plan." };
    }
    return {
      ...base, status: "ok", planLabel: item.planLabel,
      windows: item.windows.map((window) => ({
        label: window.label, usedPercent: window.usedPercent, resetsAt: window.resetsAt,
        cost: window.cost ? { usedUsdCents: window.cost.usedUsdCents, limitUsdCents: window.cost.limitUsdCents } : null,
        detail: null,
      })),
      message: "Subscription allowance; not invoice spend.",
    };
  });
}
