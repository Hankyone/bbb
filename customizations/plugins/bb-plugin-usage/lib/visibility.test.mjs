import assert from "node:assert/strict";
import { it } from "node:test";
import { isUsageRowRelevant, reportedProviderIds } from "./visibility.ts";

const row = (providerId, status, fetchedAt = 1) => ({ providerId, status, fetchedAt });
const nothingYet = new Set();

it("hides services that are absent or were never signed in", () => {
  for (const status of ["not_installed", "unauthenticated"]) {
    assert.equal(isUsageRowRelevant(row("codex", status), nothingYet), false);
  }
  assert.equal(isUsageRowRelevant(row("azure", "error"), nothingYet), false);
  assert.equal(isUsageRowRelevant(row("devin", "ok", null), nothingYet), false);
});

it("shows signed-in services, including ones that fail their first check", () => {
  assert.equal(isUsageRowRelevant(row("azure", "ok"), nothingYet), true);
  assert.equal(isUsageRowRelevant(row("codex", "error"), nothingYet), true);
  assert.equal(isUsageRowRelevant(row("claude-code", "expired"), nothingYet), true);
});

it("keeps a service listed after it signs out", () => {
  const reported = new Set(
    reportedProviderIds([row("devin", "ok"), row("xai", "ok", null), row("azure", "error")]),
  );
  assert.deepEqual([...reported], ["devin"]);
  assert.equal(isUsageRowRelevant(row("devin", "unauthenticated"), reported), true);
});
