import assert from "node:assert/strict";
import { it } from "node:test";
import { coreRows } from "./coreRows.ts";
import { withCachedUsage } from "./refreshState.ts";

const options = { cursorCopy: "Cursor", claudeSubscription: "Auto-detect" };
const now = Date.now();
const codex = { status: "ok", planLabel: "Prolite", accountEmail: null, windows: [{ label: "Weekly", usedPercent: 54, resetsAt: new Date(now + 60_000).toISOString() }] };

it("reads current provider IDs without losing Codex when another provider is missing", () => {
  const rows = coreRows({ codex, "acp-cursor": { ...codex, planLabel: "Free" } }, options, now);
  assert.equal(rows[0].windows[0].usedPercent, 54);
  assert.equal(rows[1].status, "not_installed");
  assert.equal(rows[2].status, "no_subscription");
  assert.deepEqual(rows[2].windows, []);
});

it("keeps signed out separate from the user's confirmed subscription status", () => {
  const response = { "claude-code": { status: "unauthenticated" } };
  assert.equal(coreRows(response, options)[1].status, "unauthenticated");
  assert.equal(coreRows(response, { ...options, claudeSubscription: "No subscription" })[1].status, "no_subscription");
});

it("never revives canceled, expired, or old quota readings", () => {
  const cached = coreRows({ codex }, options, now)[0];
  const failure = { ...cached, status: "error", windows: [], message: "Offline" };
  assert.equal(withCachedUsage(failure, cached, now).stale, true);
  assert.equal(withCachedUsage(failure, cached, now).fetchedAt, cached.fetchedAt);
  assert.deepEqual(withCachedUsage(failure, cached, now + 31 * 60_000).windows, []);
  assert.deepEqual(withCachedUsage(failure, cached, now + 61_000).windows, []);
  for (const status of ["no_subscription", "unauthenticated", "expired"]) {
    assert.equal(withCachedUsage({ ...failure, status }, cached, now).status, status);
    assert.deepEqual(withCachedUsage({ ...failure, status }, cached, now).windows, []);
  }
});
