import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ensureProviderRows,
  finishRefresh,
  hydrateSnapshot,
  markRowsRefreshing,
  placeholderRow,
  replaceProviderRows,
  rowIsFresh,
} from "./refreshState.ts";

const seed = (id) => ({ providerId: id, label: id, source: "test" });
const row = (id, extra = {}) => ({
  providerId: id,
  label: id,
  source: "test",
  status: "ok",
  planLabel: null,
  windows: [],
  message: null,
  stale: false,
  refreshing: false,
  fetchedAt: 1,
  promoModels: [],
  ...extra,
});

describe("refreshState", () => {
  it("clears in-flight flags when hydrating a stored snapshot", () => {
    const snapshot = hydrateSnapshot({
      fetchedAt: 9,
      refreshing: true,
      rows: [row("codex", { refreshing: true })],
    });
    assert.equal(snapshot.refreshing, false);
    assert.equal(snapshot.rows[0].refreshing, false);
  });

  it("keeps last-known rows and inserts placeholders for missing providers", () => {
    const rows = ensureProviderRows([row("codex", { planLabel: "Pro" })], [seed("codex"), seed("devin")]);
    assert.equal(rows[0].planLabel, "Pro");
    assert.equal(rows[1].providerId, "devin");
    assert.equal(rows[1].refreshing, true);
  });

  it("replaces only the finished group and leaves others refreshing", () => {
    const pending = markRowsRefreshing([row("codex"), row("devin")]);
    const next = replaceProviderRows(pending, [row("codex", { planLabel: "Plus" })]);
    assert.equal(next[0].refreshing, false);
    assert.equal(next[0].planLabel, "Plus");
    assert.equal(next[1].refreshing, true);
    assert.equal(finishRefresh(next).every((item) => item.refreshing === false), true);
  });

  it("swaps a provider's account rows in place as the account count changes", () => {
    const account = (id) => ({ account: { id, label: id } });
    const two = replaceProviderRows([row("codex"), row("claude-code"), row("devin")], [
      row("claude-code", account("main")), row("claude-code", account("backup")),
    ]);
    assert.deepEqual(two.map((item) => [item.providerId, item.account?.id ?? null]), [
      ["codex", null], ["claude-code", "main"], ["claude-code", "backup"], ["devin", null],
    ]);
    const kept = ensureProviderRows(two, [seed("codex"), seed("claude-code"), seed("devin")]);
    assert.equal(kept.length, 4);
    const one = replaceProviderRows(kept, [row("claude-code")]);
    assert.deepEqual(one.map((item) => item.providerId), ["codex", "claude-code", "devin"]);
  });

  it("builds a refreshing placeholder", () => {
    const placeholder = placeholderRow(seed("xai"));
    assert.equal(placeholder.refreshing, true);
    assert.equal(placeholder.fetchedAt, null);
  });

  it("treats recent successful rows as fresh and can mark a subset", () => {
    const now = 1_000_000;
    assert.equal(rowIsFresh(row("xai", { fetchedAt: now - 60_000 }), 10 * 60_000, now), true);
    assert.equal(rowIsFresh(row("xai", { fetchedAt: now - 60_000, stale: true }), 10 * 60_000, now), false);
    const marked = markRowsRefreshing([row("codex"), row("xai")], ["xai"]);
    assert.equal(marked[0].refreshing, false);
    assert.equal(marked[1].refreshing, true);
  });

  it("accepts an idle zero-usage window observed after reset without reviving pre-reset or nonzero quota", () => {
    const now = 1_000_000;
    const reset = now - 30_000;
    for (const [fetchedAt, usedPercent, expected] of [
      [now - 10_000, 0, true],
      [now - 40_000, 0, false],
      [now - 10_000, 70, false],
      [now - 10_000, null, false],
      [now - 11 * 60_000, 0, false],
    ]) {
      const reading = row("claude-code", {
        fetchedAt,
        windows: [{ label: "Five-hour limit", usedPercent, resetsAt: new Date(reset).toISOString(), cost: null, detail: null }],
      });
      assert.equal(rowIsFresh(reading, 10 * 60_000, now), expected, `used=${usedPercent}, fetched=${fetchedAt}`);
    }
  });
});
