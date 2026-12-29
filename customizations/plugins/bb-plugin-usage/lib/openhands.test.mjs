import assert from "node:assert/strict";
import { it } from "node:test";
import { loadOpenHandsRow, openHandsCreditsRow } from "./openhands.ts";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

it("shows credits left from the workspace budget and spend", () => {
  const row = openHandsCreditsRow({ max_budget: 100, spend: 12.345 });
  assert.equal(row.status, "ok");
  assert.equal(row.windows[0].label, "$87.66");
  assert.equal(Math.round(row.windows[0].usedPercent * 100) / 100, 12.35);
  assert.deepEqual(row.windows[0].cost, {
    usedUsdCents: 1235,
    limitUsdCents: 10000,
  });
});

it("never invents a balance when OpenHands omits the budget", () => {
  const row = openHandsCreditsRow({ max_budget: null, spend: 1 });
  assert.equal(row.status, "error");
  assert.deepEqual(row.windows, []);
});

it("reads the team behind the key, then its credits", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    return String(url).endsWith("/key/info")
      ? json(200, { info: { team_id: "team-1" } })
      : json(200, { team_info: { max_budget: 50, spend: 50 } });
  };
  const row = await loadOpenHandsRow(fetchImpl, "sk-test");
  assert.equal(
    seen[1],
    "https://llm-proxy.app.all-hands.dev/team/info?team_id=team-1",
  );
  assert.equal(row.windows[0].label, "$0.00");
  assert.equal(row.windows[0].usedPercent, 100);
});

it("reports a rejected or missing key as signed out", async () => {
  assert.equal(
    (await loadOpenHandsRow(async () => json(401, {}), "sk-bad")).status,
    "unauthenticated",
  );
  assert.equal(
    (await loadOpenHandsRow(async () => json(200, {}), null)).status,
    "unauthenticated",
  );
});

it("reports proxy outages as errors", async () => {
  const row = await loadOpenHandsRow(async () => json(502, {}), "sk-test");
  assert.equal(row.status, "error");
  assert.match(row.message, /502/);
});
