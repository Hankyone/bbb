import { describe, expect, it } from "vitest";
import { threadScope, type ContextSnapshot } from "@bb/domain";
import type { ThreadEventWithMeta } from "../src/build-event-projection.js";
import { extractThreadContextWindowUsage } from "../src/thread-context-window-usage.js";

const snapshot: ContextSnapshot = {
  capturedAt: "2026-09-11T12:00:00.000Z",
  providerSessionId: "session-1",
  providerTurnId: null,
  model: "claude-test",
  usedTokens: 100,
  contextWindowTokens: 1_000,
  autoCompactAtTokens: null,
  estimated: true,
  categories: [
    { id: "custom", label: "Custom", kind: "used", tokens: 100, entries: [] },
  ],
};

function event(
  seq: number,
  usage: {
    usedTokens: number | null;
    modelContextWindow: number | null;
    snapshot?: ContextSnapshot;
    cost?: { amount: number; currency: string };
  },
): ThreadEventWithMeta {
  return {
    meta: {
      seq,
      id: `event-${seq}`,
      createdAt: Date.parse(snapshot.capturedAt),
    },
    event: {
      type: "thread/contextWindowUsage/updated",
      threadId: "thread-1",
      providerThreadId: "session-1",
      scope: threadScope(),
      contextWindowUsage: { ...usage, estimated: true },
    },
  };
}
const first = event(1, {
  usedTokens: 100,
  modelContextWindow: 1_000,
  snapshot,
});

describe("context snapshot projection", () => {
  it("keeps the last measured snapshot through later estimates of the same session", () => {
    expect(
      extractThreadContextWindowUsage([
        event(3, { usedTokens: 180, modelContextWindow: 1_000 }),
        event(2, { usedTokens: 150, modelContextWindow: null }),
        first,
      ]),
    ).toEqual({
      usedTokens: 180,
      modelContextWindow: 1_000,
      estimated: true,
      snapshot,
    });
  });
  it("drops the snapshot after a measured aggregate or a window change", () => {
    const measured = event(2, { usedTokens: 150, modelContextWindow: 1_000 });
    if (measured.event.type === "thread/contextWindowUsage/updated") {
      measured.event.contextWindowUsage.estimated = false;
    }
    expect(extractThreadContextWindowUsage([first, measured])).toEqual({
      usedTokens: 150,
      modelContextWindow: 1_000,
      estimated: false,
    });
    expect(
      extractThreadContextWindowUsage([
        first,
        event(2, { usedTokens: 150, modelContextWindow: 2_000 }),
      ]),
    ).toEqual({ usedTokens: 150, modelContextWindow: 2_000, estimated: true });
  });
  it("invalidates prior usage on reset and restores only the new measurement", () => {
    const reset = event(2, { usedTokens: null, modelContextWindow: null });
    expect(extractThreadContextWindowUsage([first, reset])).toBeNull();
    expect(
      extractThreadContextWindowUsage([
        first,
        reset,
        event(3, { usedTokens: 200, modelContextWindow: 1_000 }),
      ]),
    ).toEqual({ usedTokens: 200, modelContextWindow: 1_000, estimated: true });
  });
  it("does not attach a snapshot measured for another window", () => {
    expect(
      extractThreadContextWindowUsage([
        event(2, { usedTokens: 100, modelContextWindow: 2_000, snapshot }),
      ]),
    ).not.toHaveProperty("snapshot");
  });
});

describe("auto-compact point", () => {
  const withPoint = event(1, {
    usedTokens: 100,
    modelContextWindow: 1_000,
    snapshot: { ...snapshot, autoCompactAtTokens: 500 },
  });
  const measured = (seq: number, usedTokens: number) => {
    const update = event(seq, { usedTokens, modelContextWindow: 1_000 });
    if (update.event.type === "thread/contextWindowUsage/updated") {
      update.event.contextWindowUsage.estimated = false;
    }
    return update;
  };

  it("keeps the snapshot's point through later estimates and drops it after a measurement", () => {
    expect(
      extractThreadContextWindowUsage([
        withPoint,
        event(2, { usedTokens: 200, modelContextWindow: 1_000 }),
      ]),
    ).toMatchObject({ usedTokens: 200, autoCompactAtTokens: 500 });
    expect(
      extractThreadContextWindowUsage([withPoint, measured(2, 200)]),
    ).not.toHaveProperty("autoCompactAtTokens");
  });

  it("follows the newest snapshot, including one with auto-compaction off", () => {
    const off = event(3, {
      usedTokens: 300,
      modelContextWindow: 1_000,
      snapshot,
    });
    expect(
      extractThreadContextWindowUsage([withPoint, off]),
    ).not.toHaveProperty("autoCompactAtTokens");
  });

  it("drops the point from an earlier provider session", () => {
    const next = event(2, { usedTokens: 200, modelContextWindow: 1_000 });
    if (next.event.type === "thread/contextWindowUsage/updated") {
      next.event.providerThreadId = "session-2";
    }
    expect(
      extractThreadContextWindowUsage([withPoint, next]),
    ).not.toHaveProperty("autoCompactAtTokens");
  });
});

describe("auto-compact display window", () => {
  const compactSnapshot = {
    ...snapshot,
    usedTokens: 128_000,
    contextWindowTokens: 256_000,
    autoCompactAtTokens: 230_000,
    categories: [],
  };
  const captured = event(1, {
    usedTokens: 128_000,
    modelContextWindow: 256_000,
    snapshot: compactSnapshot,
  });

  it("keeps the snapshot window across successive estimates and replaces it with a new snapshot", () => {
    const events = [captured];
    expect(extractThreadContextWindowUsage(events)?.modelContextWindow).toBe(
      256_000,
    );
    for (const [seq, usedTokens] of [
      [2, 140_000],
      [3, 150_000],
    ]) {
      events.push(event(seq, { usedTokens, modelContextWindow: 1_000_000 }));
      expect(extractThreadContextWindowUsage([...events].reverse())).toEqual({
        usedTokens,
        modelContextWindow: 256_000,
        estimated: true,
        autoCompactAtTokens: 230_000,
        snapshot: compactSnapshot,
      });
    }
    const nextSnapshot = {
      ...compactSnapshot,
      usedTokens: 160_000,
      contextWindowTokens: 300_000,
    };
    events.push(
      event(4, {
        usedTokens: 160_000,
        modelContextWindow: 300_000,
        snapshot: nextSnapshot,
      }),
    );
    expect(extractThreadContextWindowUsage(events)).toEqual({
      usedTokens: 160_000,
      modelContextWindow: 300_000,
      estimated: true,
      autoCompactAtTokens: 230_000,
      snapshot: nextSnapshot,
    });
  });

  it.each(["reset", "disabled", "session"])(
    "stops retaining the old window after %s",
    (boundary) => {
      const update = event(3, {
        usedTokens: 160_000,
        modelContextWindow: 1_000_000,
      });
      if (
        boundary === "session" &&
        update.event.type === "thread/contextWindowUsage/updated"
      ) {
        update.event.providerThreadId = "session-2";
      }
      const middle =
        boundary === "disabled"
          ? event(2, {
              usedTokens: 140_000,
              modelContextWindow: 1_000_000,
              snapshot: {
                ...compactSnapshot,
                usedTokens: 140_000,
                contextWindowTokens: 1_000_000,
                autoCompactAtTokens: null,
              },
            })
          : event(2, { usedTokens: null, modelContextWindow: null });
      expect(
        extractThreadContextWindowUsage(
          boundary === "session"
            ? [captured, update]
            : [captured, middle, update],
        ),
      ).toEqual({
        usedTokens: 160_000,
        modelContextWindow: 1_000_000,
        estimated: true,
        ...(boundary === "disabled" &&
        middle.event.type === "thread/contextWindowUsage/updated"
          ? { snapshot: middle.event.contextWindowUsage.snapshot }
          : {}),
      });
    },
  );
});
