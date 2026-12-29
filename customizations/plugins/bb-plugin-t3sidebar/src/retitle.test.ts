import { describe, expect, it } from "vitest";
import { retitleThreads, summarizeRetitle } from "./retitle";

describe("retitleThreads", () => {
  it("runs in parallel up to the limit and keeps input order", async () => {
    let running = 0;
    let peak = 0;
    const results = await retitleThreads(
      ["a", "b", "c", "d", "e", "a"],
      async (threadId) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) =>
          setTimeout(resolve, threadId === "a" ? 20 : 5),
        );
        running -= 1;
        return `🧭 ${threadId}`;
      },
      2,
    );
    expect(peak).toBe(2);
    expect(results.map((result) => result.threadId)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
    expect(results[0]).toEqual({ threadId: "a", title: "🧭 a", error: null });
  });

  it("reports each failure without stopping the others", async () => {
    const results = await retitleThreads(["ok", "bad"], async (threadId) => {
      if (threadId === "bad") throw new Error("No messages yet");
      return "🧭 Fine";
    });
    expect(results).toEqual([
      { threadId: "ok", title: "🧭 Fine", error: null },
      { threadId: "bad", title: null, error: "No messages yet" },
    ]);
    expect(summarizeRetitle(results)).toEqual({
      ok: false,
      message: "Retitled 1 of 2 threads",
      description: "No messages yet",
    });
  });
});
