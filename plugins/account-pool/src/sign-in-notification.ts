import type { Client } from "@get-bb/plugin";
import type { Plugins } from "@get-bb/plugin/experimental";
import type { ServerContext } from "@get-bb/plugin/server";
import { z } from "zod";
import type { AccountStore } from "./store.js";

const sentSchema = z.object({ channels: z.array(z.string()) });

export async function notifySignInExpired(
  ctx: {
    readonly log: Pick<ServerContext["log"], "warn">;
    readonly plugins: Pick<Client<typeof Plugins>, "callRpc">;
  },
  accounts: AccountStore,
  accountId: string,
): Promise<void> {
  const account = await accounts.get(accountId);
  if (account === null) return;
  const provider = account.provider === "claude" ? "Claude" : "Codex";
  const who = account.email ?? account.label;
  try {
    await ctx.plugins.callRpc({
      pluginId: "push-notifications",
      method: "notifications.send",
      input: {
        title: `${provider} sign-in expired · ${account.label}`,
        body: `Account Pooler stopped using ${who}. Sign in again: bb pool account login ${account.id}`,
      },
      outputSchema: sentSchema,
    });
  } catch (error) {
    ctx.log.warn(
      `Account Pooler could not send the sign-in expired notification for ${account.id}: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
}
