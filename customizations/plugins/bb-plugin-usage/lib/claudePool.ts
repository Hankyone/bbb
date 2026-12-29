import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { UsageRow } from "./contract";

const accountFields = {
  accountEmail: z.string().nullable(),
  planLabel: z.string().nullable(),
};
const measurementSchema = z.object({
  observedAt: z.number().int().nonnegative().nullable(),
  usage: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ok"),
      ...accountFields,
      windows: z.array(z.object({
        label: z.string(),
        usedPercent: z.number().nonnegative(),
        resetsAt: z.string().nullable(),
        cost: z.object({ usedUsdCents: z.number(), limitUsdCents: z.number() }).nullable(),
      })),
    }),
    z.object({ status: z.literal("not_installed"), ...accountFields }),
    z.object({ status: z.literal("unauthenticated"), ...accountFields }),
    z.object({ status: z.literal("expired"), ...accountFields }),
    z.object({ status: z.literal("error"), ...accountFields, message: z.string() }),
  ]),
});
const poolAccountsSchema = z.object({
  accounts: z.array(z.object({
    id: z.string(), provider: z.string(), enabled: z.boolean(),
    priority: z.number(), label: z.string(), email: z.string().nullable(),
  })),
});

type PoolAccount = { id: string; label: string | null };

function baseRow(account: PoolAccount): UsageRow {
  return {
    providerId: "claude-code", label: "Claude Code", account,
    source: "Account Pooler · selected Claude account", status: "error",
    planLabel: null, windows: [], message: null, stale: false,
    refreshing: false, fetchedAt: Date.now(), promoModels: [],
  };
}

async function loadAccountRow(sdk: BbPluginApi["sdk"], account: PoolAccount): Promise<UsageRow> {
  const base = baseRow(account);
  try {
    const result = await sdk.plugins.callRpc({
      pluginId: "account-pool", method: "provider-usage.v1.getResource",
      input: { resourceId: account.id, refresh: true }, outputSchema: measurementSchema,
    });
    const usage = result.usage;
    return {
      ...base, status: usage.status, planLabel: usage.planLabel,
      source: `Account Pooler · ${usage.accountEmail ?? "selected Claude account"}`,
      fetchedAt: usage.status === "ok" ? result.observedAt : base.fetchedAt,
      windows: usage.status === "ok" ? usage.windows.map((window) => ({ ...window, detail: null })) : [],
      message: usage.status === "error" ? usage.message : null,
    };
  } catch {
    return { ...base, message: "Could not read this Claude account from Account Pooler." };
  }
}

export async function loadClaudePoolRows(
  sdk: BbPluginApi["sdk"],
  mainAccountId: string,
): Promise<UsageRow[]> {
  let accounts: z.infer<typeof poolAccountsSchema>["accounts"];
  try {
    const status = await sdk.plugins.callRpc({
      pluginId: "account-pool", method: "status.get", input: null, outputSchema: poolAccountsSchema,
    });
    accounts = status.accounts.filter((account) => account.provider === "claude");
  } catch {
    return [{ ...baseRow({ id: mainAccountId, label: null }), message: "Could not read Claude accounts from Account Pooler. Check that the plugin is enabled." }];
  }
  const main = accounts.find((account) => account.id === mainAccountId);
  if (!main) {
    return [{ ...baseRow({ id: mainAccountId, label: null }), message: "The configured Claude account is no longer in Account Pooler. Check the account ID." }];
  }
  const others = accounts
    .filter((account) => account.enabled && account.id !== main.id)
    .sort((a, b) => a.priority - b.priority);
  return Promise.all([main, ...others].map((account) => loadAccountRow(sdk, { id: account.id, label: account.label })));
}
