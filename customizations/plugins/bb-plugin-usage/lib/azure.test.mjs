import assert from "node:assert/strict";
import { it } from "node:test";
import { azureCreditsRow, loadAzureRow } from "./azure.ts";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const NOW = Date.parse("2026-12-20T00:00:00Z");

it("totals only unexpired lots and prefers the estimated balance", () => {
  const row = azureCreditsRow(
    { estimatedBalance: { value: 1968.16 }, currentBalance: { value: 2028.86 } },
    [
      { originalAmount: { value: 5000 }, expirationDate: "2027-05-04T16:52:56Z" },
      { originalAmount: { value: 1000 }, expirationDate: "2026-01-01T00:00:00Z" },
    ],
    NOW,
  );
  assert.equal(row.status, "ok");
  assert.equal(row.windows[0].label, "$1,968.16");
  assert.deepEqual(row.windows[0].cost, { usedUsdCents: 303184, limitUsdCents: 500000 });
  assert.match(row.windows[0].detail, /of \$5,000\.00 credits left · expires May 4, 2027/);
});

it("never invents a balance when no credit lot is active", () => {
  const row = azureCreditsRow(
    { estimatedBalance: { value: 10 } },
    [{ originalAmount: { value: 5000 }, expirationDate: "2026-01-01T00:00:00Z" }],
    NOW,
  );
  assert.equal(row.status, "error");
  assert.deepEqual(row.windows, []);
});

it("follows the subscription's billing profile to its credits", async () => {
  const seen = [];
  const profile = "/providers/Microsoft.Billing/billingAccounts/a/billingProfiles/p";
  const fetchImpl = async (url) => {
    const path = String(url).replace("https://management.azure.com", "");
    seen.push(path.split("?")[0]);
    if (path.includes("billingProperty")) return json(200, { properties: { billingProfileId: profile } });
    if (path.includes("balanceSummary"))
      return json(200, { properties: { balanceSummary: { estimatedBalance: { value: 0 } } } });
    return json(200, { value: [{ properties: { originalAmount: { value: 50 }, expirationDate: "2999-01-01T00:00:00Z" } }] });
  };
  const row = await loadAzureRow(fetchImpl, { accessToken: "t", subscription: "sub-1" });
  assert.equal(seen[0], "/subscriptions/sub-1/providers/Microsoft.Billing/billingProperty/default");
  assert.ok(seen.includes(`${profile}/providers/Microsoft.Consumption/lots`));
  assert.equal(row.windows[0].usedPercent, 100);
});

it("reports a rejected or missing login as signed out", async () => {
  assert.equal((await loadAzureRow(async () => json(401, {}), { accessToken: "x", subscription: "s" })).status, "unauthenticated");
  assert.equal((await loadAzureRow(fetch, null)).status, "unauthenticated");
});
