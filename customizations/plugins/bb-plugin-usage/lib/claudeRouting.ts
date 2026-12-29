import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ClaudeRouting } from "./contract";

const poolStatusSchema = z.object({
  routing: z.object({ claude: z.boolean() }),
  accounts: z.array(z.object({
    id: z.string(), provider: z.enum(["claude", "codex"]), enabled: z.boolean(),
    priority: z.number(), label: z.string(), email: z.string().nullable(),
    lastUsedAt: z.number().int().nonnegative().nullable(),
  })),
});

export function routingDisplayKey(routing: ClaudeRouting): string {
  return JSON.stringify([routing.state, routing.primaryAccountLabel, routing.accountLabel]);
}

export async function loadClaudeRouting(
  sdk: BbPluginApi["sdk"],
  primaryAccountId: string,
): Promise<ClaudeRouting> {
  const unavailable: ClaudeRouting = {
    state: "unknown", primaryAccountLabel: null, accountLabel: null, lastUsedAt: null,
  };
  try {
    const status = await sdk.plugins.callRpc({
      pluginId: "account-pool", method: "status.get", input: null,
      outputSchema: poolStatusSchema,
    });
    if (!status.routing.claude) return unavailable;
    const accounts = status.accounts.filter((account) => account.provider === "claude");
    const primary = primaryAccountId.trim()
      ? accounts.find((account) => account.id === primaryAccountId.trim())
      : accounts.filter((account) => account.enabled).sort((a, b) => a.priority - b.priority)[0];
    if (!primary) return unavailable;
    const latest = accounts.filter((account) => account.lastUsedAt !== null)
      .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))[0];
    if (!latest) return { ...unavailable, primaryAccountLabel: primary.email ?? primary.label };
    return {
      state: latest.id === primary.id ? "primary" : "backup",
      primaryAccountLabel: primary.email ?? primary.label,
      accountLabel: latest.email ?? latest.label,
      lastUsedAt: latest.lastUsedAt,
    };
  } catch {
    return unavailable;
  }
}
