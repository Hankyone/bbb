import { describe, expect, it } from "vitest";
import {
  applyJsonTextDelta,
  encodeJsonTextDelta,
} from "../src/json-text-delta.js";

function listText(ids: readonly number[], title = "Thread"): string {
  return JSON.stringify({
    threads: ids.map((id) => ({
      id,
      title: `${title} }, "${id}"`,
      runtime: { status: "idle" },
      updatedAt: 1_700_000_000_000 + id,
    })),
    nextCursor: null,
  });
}

const ids = Array.from({ length: 300 }, (_, index) => index);

describe("JSON text delta", () => {
  it.each([
    ["one item added at the front", listText([300, ...ids])],
    ["reordered", listText([...ids].reverse())],
    ["shortened", listText(ids.slice(10, 20))],
    ["unrelated", listText(ids, "Other")],
    ["empty", "{}"],
  ])("rebuilds the exact text: %s", (_name, next) => {
    const base = listText(ids);
    const delta: unknown = JSON.parse(
      JSON.stringify(encodeJsonTextDelta(base, next)),
    );
    expect(applyJsonTextDelta(base, delta)).toBe(next);
  });

  it("stays small when little changed", () => {
    const base = listText(ids);
    const next = base.replace('"status":"idle"', '"status":"active"');
    expect(JSON.stringify(encodeJsonTextDelta(base, next)).length).toBeLessThan(
      base.length / 50,
    );
  });

  it("refuses a delta made for another base", () => {
    const delta = encodeJsonTextDelta(listText(ids), listText([300, ...ids]));
    expect(() => applyJsonTextDelta(listText([1, 2]), delta)).toThrow();
  });
});
