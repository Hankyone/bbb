import { describe, expect, it } from "vitest";
import { judgeSamples } from "../../../scripts/perf/page-watch.mjs";

function samples({ busy = 0, elements = [0, 0, 0], calls = 0, stopped }) {
  return elements.map((count, at) => ({
    at,
    busy: at * busy,
    elements: 1_000 + count,
    observers: [
      {
        calls: at * calls,
        stopped: stopped === true,
        script: "app.js:1:1",
        changes: ["childList in span +img -img"],
      },
    ],
  }));
}

describe("judgeSamples", () => {
  it("accepts a quiet page", () => {
    expect(judgeSamples(samples({ busy: 0.05, calls: 5 })).problems).toEqual(
      [],
    );
  });

  it("reports a page that stays busy", () => {
    expect(judgeSamples(samples({ busy: 0.8 })).problems).toEqual([
      "busy 80% of the time",
    ]);
  });

  it("reports elements that keep being added, not one late addition", () => {
    expect(
      judgeSamples(samples({ elements: [0, 40, 90] })).problems,
    ).toHaveLength(1);
    expect(judgeSamples(samples({ elements: [0, 90, 90] })).problems).toEqual(
      [],
    );
  });

  it("allows growth and frequent changes while a turn is running", () => {
    const busy = samples({ elements: [0, 40, 90], calls: 60 });
    expect(judgeSamples(busy, { changing: true }).problems).toEqual([]);
    expect(judgeSamples(busy).problems).toHaveLength(2);
  });

  it("always reports an observer that had to be stopped", () => {
    expect(
      judgeSamples(samples({ stopped: true }), { changing: true }).problems,
    ).toEqual([
      "change observer loop in app.js:1:1: childList in span +img -img",
    ]);
  });
});
