import assert from "node:assert/strict";
import { it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";

for (const scenario of ["backup", "primary", "unused", "disabled", "missing", "failure"]) {
  it(`reports the actual latest Claude route independently of quota: ${scenario}`, async () => {
    const accounts = [
      { id: "main", provider: "claude", priority: 1, label: "Main", email: "main@example.com", enabled: true, lastUsedAt: scenario === "primary" ? 200 : scenario === "unused" ? null : 100 },
      { id: "backup", provider: "claude", priority: 2, label: "Backup", email: "backup@example.com", enabled: true, lastUsedAt: scenario === "unused" ? null : 150 },
      { id: "codex", provider: "codex", priority: 1, label: "Codex", email: null, enabled: true, lastUsedAt: 300 },
    ];
    const host = createFakePluginHost({
      pluginId: "usage", settings: { claudePoolAccountId: scenario === "missing" ? "removed" : "main" },
      sdk: { plugins: { callRpc: async (request) => {
        if (scenario === "failure") throw new Error("Pool unavailable");
        assert.equal(request.pluginId, "account-pool");
        assert.equal(request.method, "status.get");
        assert.equal(request.input, null);
        return request.outputSchema.parse({ accounts, routing: { claude: scenario !== "disabled" } });
      } } },
    });
    try {
      await plugin(host.bb);
      const rpc = await host.harness.behavior.callRpc("claudeRouting", {});
      const cli = await host.harness.behavior.runCli(["--routing", "--json"]);
      assert.equal(cli.exitCode, 0);
      assert.deepEqual(JSON.parse(cli.stdout), rpc);
      const expected = scenario === "primary" ? "primary" : scenario === "backup" ? "backup" : "unknown";
      assert.equal(rpc.state, expected);
      assert.equal(rpc.accountLabel, expected === "unknown" ? null : `${expected === "primary" ? "main" : "backup"}@example.com`);
      assert.equal(rpc.lastUsedAt, expected === "unknown" ? null : expected === "primary" ? 200 : 150);
    } finally {
      await host.harness.lifecycle.dispose();
    }
  });
}

it("pushes Claude routing to clients only when its displayed account changes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const uses = [
    { main: 200, backup: 100 },
    { main: 300, backup: 100 },
    { main: 300, backup: 400 },
  ];
  let call = 0;
  const host = createFakePluginHost({
    pluginId: "usage", settings: { claudePoolAccountId: "main" },
    sdk: { plugins: { callRpc: async (request) => {
      const use = uses[Math.min(call++, uses.length - 1)];
      return request.outputSchema.parse({
        routing: { claude: true },
        accounts: [
          { id: "main", provider: "claude", priority: 1, label: "Main", email: "main@example.com", enabled: true, lastUsedAt: use.main },
          { id: "backup", provider: "claude", priority: 2, label: "Backup", email: "backup@example.com", enabled: true, lastUsedAt: use.backup },
        ],
      });
    } } },
  });
  try {
    await plugin(host.bb);
    const service = host.harness.behavior.runService("claude-routing");
    const routingSignals = () => host.harness.behavior.realtimeSignals.filter((signal) => signal.channel === "usage:routing");
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    for (let i = 0; i < 2; i++) {
      t.mock.timers.tick(5_000);
      await settle();
    }
    assert.deepEqual(routingSignals().map((signal) => signal.payload.state), ["primary", "backup"]);
    service.controller.abort();
    await service.done;
  } finally {
    await host.harness.lifecycle.dispose();
  }
});
