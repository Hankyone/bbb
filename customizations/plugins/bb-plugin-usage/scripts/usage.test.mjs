import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { refreshStoredCredential } from "./oauth-store.mjs";
import { xaiWindows } from "./pi-providers-snapshot.mjs";

it("does not turn omitted xAI quotas into zero usage and accepts wrapped amounts", () => {
  assert.equal(xaiWindows({ config: { isUnifiedBillingUser: true, currentPeriod: { type: "WEEKLY" } } })[0].usedPercent, null);
  const window = xaiWindows({ config: { used: { val: 200 }, monthlyLimit: { val: 1000 } } })[0];
  assert.equal(window.usedPercent, 20);
  assert.deepEqual(window.cost, { usedUsdCents: 200, limitUsdCents: 1000 });
});

it("persists a rotated token once under concurrent refreshes without losing other providers", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "bb-usage-oauth-")), "auth.json");
  await writeFile(path, JSON.stringify({ xai: { access: "old", refresh: "old-refresh", expires: 1 }, other: { access: "untouched" } }), { mode: 0o600 });
  let refreshes = 0;
  const refresh = async (current) => {
    refreshes++;
    assert.equal(current.refresh, "old-refresh");
    return { access: "new", refresh: "rotated", expires: Date.now() + 3_600_000 };
  };
  const rows = await Promise.all([refreshStoredCredential(path, "xai", refresh, "old"), refreshStoredCredential(path, "xai", refresh, "old")]);
  assert.equal(refreshes, 1);
  assert.equal(rows[0].access, "new");
  assert.equal(rows[1].access, "new");
  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.equal(saved.xai.refresh, "rotated");
  assert.deepEqual(saved.other, { access: "untouched" });
  await refreshStoredCredential(path, "xai", async (current) => ({ ...current, access: "renewed" }), "new", true);
  assert.equal(JSON.parse(await readFile(path, "utf8")).xai.access, "renewed");
});
