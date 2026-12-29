import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { mountUsagePopover, USAGE_TOGGLE_EVENT, USAGE_SNAPSHOT_EVENT } from "./usagePopover.ts";

const originalGlobals = new Map();
let current = null;

function setup(snapshot) {
  const dom = new JSDOM('<!doctype html><html><body><button aria-label="Usage"><svg data-icon="Zap" fill="none"><path d="M12 2L4 14h8l-2 8 10-12h-8z"></path></svg></button></body></html>', {
    url: "http://localhost/",
  });
  for (const key of ["window", "document", "Element", "Node", "fetch"]) {
    originalGlobals.set(key, globalThis[key]);
  }
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Element = dom.window.Element;
  globalThis.Node = dom.window.Node;
  const calls = [];
  let routing = { state: "unknown", primaryAccountLabel: null, accountLabel: null, lastUsedAt: null };
  const old = Date.now() - 13 * 60_000;
  const stale = snapshot ?? {
    fetchedAt: old,
    refreshing: false,
    rows: [{
      providerId: "codex",
      label: "Codex",
      source: "test",
      status: "ok",
      planLabel: null,
      windows: [],
      message: null,
      stale: true,
      refreshing: false,
      fetchedAt: old,
      promoModels: [],
    }],
  };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const result = String(url).endsWith("/claudeRouting") ? routing : String(url).endsWith("/refresh")
      ? { ...stale, refreshing: true, rows: stale.rows.map((row) => ({ ...row, refreshing: true })) }
      : stale;
    return { ok: true, json: async () => ({ ok: true, result }) };
  };
  const controller = new AbortController();
  mountUsagePopover({ pluginId: "usage", signal: controller.signal });
  current = { dom, controller };
  return { dom, calls, controller, stale, setRouting: (value) => { routing = value; } };
}

afterEach(() => {
  current?.controller.abort();
  current?.dom.window.close();
  current = null;
  for (const [key, value] of originalGlobals) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
  originalGlobals.clear();
});

describe("Usage popover refresh", () => {
  it("updates the closed sidebar bolt for backup routing, survives replacement, and clears on primary or unknown", async () => {
    const { dom, setRouting, controller, stale } = setup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const original = dom.window.document.querySelector('button[aria-label="Usage"]');
    const change = async (state) => {
      setRouting({ state, primaryAccountLabel: "main@example.com", accountLabel: state === "backup" ? "backup@example.com" : state === "primary" ? "main@example.com" : null, lastUsedAt: state === "unknown" ? null : Date.now() });
      dom.window.dispatchEvent(new dom.window.CustomEvent(USAGE_SNAPSHOT_EVENT, { detail: stale }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await change("backup");
    assert.equal(original.querySelector("path").getAttribute("fill"), "currentColor");
    assert.match(original.getAttribute("aria-description"), /backup account: backup@example.com/);
    assert.equal(dom.window.document.querySelector(".usage-popover").hidden, true);
    const replacement = original.cloneNode(true);
    replacement.removeAttribute("title");
    replacement.removeAttribute("aria-description");
    replacement.removeAttribute("data-claude-routing");
    replacement.querySelector("path").removeAttribute("fill");
    original.replaceWith(replacement);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(replacement.querySelector("path").getAttribute("fill"), "currentColor");
    await change("primary");
    assert.equal(replacement.querySelector("path").getAttribute("fill"), "none");
    assert.match(replacement.getAttribute("title"), /primary account: main@example.com/);
    await change("unknown");
    assert.equal(replacement.querySelector("path").getAttribute("fill"), "none");
    assert.match(replacement.getAttribute("aria-description"), /routing unavailable/);
    controller.abort();
    assert.equal(replacement.querySelector("path").hasAttribute("fill"), false);
    assert.equal(replacement.hasAttribute("data-claude-routing"), false);
    assert.equal(replacement.hasAttribute("title"), false);
  });
  it("refreshes on hover after the sidebar replaces its button", () => {
    const { dom, calls } = setup();
    const original = dom.window.document.querySelector('button[aria-label="Usage"]');
    const replacement = original.cloneNode();
    original.replaceWith(replacement);
    replacement.dispatchEvent(new dom.window.MouseEvent("pointerover", { bubbles: true }));
    assert.equal(calls.filter((url) => url.endsWith("/refresh")).length, 1);
  });

  it("refreshes a stale snapshot when the popup opens without hover", async () => {
    const { dom, calls } = setup();
    dom.window.dispatchEvent(new dom.window.CustomEvent(USAGE_TOGGLE_EVENT));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.filter((url) => url.endsWith("/snapshot")).length, 1);
    assert.equal(calls.filter((url) => url.endsWith("/refresh")).length, 1);
    assert.match(dom.window.document.querySelector(".usage-popover").textContent, /Refreshing/);
  });

  it("shows both Claude reset countdowns from the session and weekly windows", async () => {
    const now = Date.now();
    const sessionReset = new Date(now + 100 * 60_000).toISOString();
    const weeklyReset = new Date(now + 2 * 24 * 60 * 60_000).toISOString();
    const { dom } = setup({
      fetchedAt: now,
      refreshing: false,
      rows: [{
        providerId: "claude-code",
        label: "Claude Code",
        source: "test",
        status: "ok",
        planLabel: null,
        windows: [
          { label: "Five-hour limit", usedPercent: 2, resetsAt: sessionReset, cost: null, detail: null },
          { label: "Weekly limit", usedPercent: 16, resetsAt: weeklyReset, cost: null, detail: null },
          { label: "Weekly · fable", usedPercent: 0, resetsAt: weeklyReset, cost: null, detail: null },
        ],
        message: null,
        stale: false,
        refreshing: false,
        fetchedAt: now,
        promoModels: [],
      }],
    });
    dom.window.dispatchEvent(new dom.window.CustomEvent(USAGE_TOGGLE_EVENT));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const resets = dom.window.document.querySelector(".usage-reset-times");
    assert.deepEqual(
      [...dom.window.document.querySelectorAll(".usage-k")].map((label) => label.textContent),
      ["5h", "All wk", "Fable wk"],
    );
    assert.match(resets.textContent, /5h/);
    assert.match(resets.textContent, /Weekly/);
    assert.deepEqual(
      [...resets.querySelectorAll(".usage-reset-countdown")].map((reset) => reset.textContent),
      ["Resets in 2h", "Resets in 2d"],
    );
  });
});
