import assert from "node:assert/strict";
import { it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";

const poolAccounts = [
  { id: "backup-account", provider: "claude", enabled: true, priority: 1, label: "Backup", email: "backup@example.com" },
  { id: "main-account", provider: "claude", enabled: true, priority: 2, label: "Main", email: "main@example.com" },
  { id: "parked-account", provider: "claude", enabled: false, priority: 3, label: "Parked", email: "parked@example.com" },
  { id: "codex-account", provider: "codex", enabled: true, priority: 1, label: "Codex", email: null },
];
const usedPercentFor = { "main-account": 74, "backup-account": 12 };

for (const scenario of ["pooled", "missing", "local", "canceled"]) {
  it(`shows Claude usage for the configured accounts: ${scenario}`, async () => {
    const requests = [];
    const host = createFakePluginHost({
      pluginId: "usage",
      settings: {
        showXai: false, showAntigravity: false, showDevin: false,
        claudePoolAccountId: scenario === "local" ? "" : scenario === "missing" ? "removed-account" : "main-account",
        claudeSubscription: scenario === "canceled" ? "No subscription" : "Auto-detect",
      },
      sdk: {
        system: { usageLimits: async () => ({
          codex: { status: "ok", planLabel: "Pro", windows: [{ label: "Weekly", usedPercent: 16, resetsAt: null }] },
          "claude-code": { status: scenario === "local" ? "unauthenticated" : "ok", planLabel: "Backup", windows: [{ label: "Weekly", usedPercent: 99, resetsAt: null }] },
        }) },
        plugins: { callRpc: async (request) => {
          requests.push(request);
          if (request.method === "status.get") return request.outputSchema.parse({ accounts: poolAccounts });
          const account = poolAccounts.find((candidate) => candidate.id === request.input.resourceId);
          return request.outputSchema.parse({
            observedAt: Date.now(), usage: {
              status: "ok", accountEmail: account.email, planLabel: "Max (5x)",
              windows: [{ label: "Weekly limit", usedPercent: usedPercentFor[account.id], resetsAt: null, cost: null }],
            },
          });
        } },
      },
    });
    try {
      await host.bb.storage.kv.set("last-good:claude-code", {
        providerId: "claude-code", label: "Claude Code", source: "Local backup",
        status: "ok", planLabel: "Backup", windows: [{ label: "Weekly", usedPercent: 99, resetsAt: null, cost: null, detail: null }],
        message: null, stale: false, refreshing: false, fetchedAt: Date.now(), promoModels: [],
      });
      await plugin(host.bb);
      const output = await host.harness.behavior.runCli(["--refresh", "--json"]);
      assert.equal(output.exitCode, 0);
      const rows = JSON.parse(output.stdout).rows;
      assert.equal(rows.find((row) => row.providerId === "codex").windows[0].usedPercent, 16);
      const claude = rows.filter((row) => row.providerId === "claude-code");
      const usageRequests = requests.filter((request) => request.method === "provider-usage.v1.getResource");
      if (scenario === "pooled") {
        assert.deepEqual(claude.map((row) => [row.account.label, row.windows[0].usedPercent, row.source]), [
          ["Main", 74, "Account Pooler · main@example.com"],
          ["Backup", 12, "Account Pooler · backup@example.com"],
        ]);
        assert.deepEqual(usageRequests.map((request) => request.input.resourceId).sort(), ["backup-account", "main-account"]);
      } else {
        assert.equal(claude.length, 1);
        assert.equal(claude[0].status, scenario === "missing" ? "error" : scenario === "local" ? "unauthenticated" : "no_subscription");
        assert.deepEqual(claude[0].windows, []);
        assert.equal(usageRequests.length, 0);
      }
    } finally {
      await host.harness.lifecycle.dispose();
    }
  });
}
