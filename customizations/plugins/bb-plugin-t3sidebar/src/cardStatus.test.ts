import { describe, expect, it } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import {
  cardStatus,
  childRows,
  placeOf,
  sortByNeed,
  splitChildRows,
  summaryParts,
  usualPlaces,
} from "./cardStatus";
import { hydrateSettledThread } from "./inbox";
import type { ThreadRecapStatus } from "./recapStatus";

function thread(
  id: string,
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    ...hydrateSettledThread({
      id,
      projectId: "proj",
      title: id,
      titleFallback: null,
      parentThreadId: null,
      providerId: "codex",
      createdAt: 1,
      updatedAt: 100,
      latestAttentionAt: 100,
    }),
    isArchived: false,
    ...overrides,
  };
}

const recap = (
  state: ThreadRecapStatus["state"],
  phrase = "Something",
  generatedAt = 200,
): ThreadRecapStatus => ({ state, phrase, generatedAt });

const finished = { state: "finished", phrase: "Finished" };

const working = {
  status: "active",
  runtimeStatus: "active",
  indicator: "runtime",
} as const;

describe("cardStatus", () => {
  it("shows the recap's status on an idle thread and Finished without one", () => {
    expect(cardStatus(thread("a"), recap("look", "Check the export"))).toEqual({
      state: "look",
      phrase: "Check the export",
    });
    expect(cardStatus(thread("a"), null)).toEqual(finished);
    expect(cardStatus(thread("a"), undefined)).toEqual(finished);
  });

  it("never lets an older recap describe a newer turn", () => {
    const later = thread("a", { experimental_statusChangedAt: 300 });
    expect(cardStatus(later, recap("needs_you"))).toEqual(finished);
  });

  it.each([
    [
      { hasPendingInteraction: true, ...working },
      "needs_you",
      "Needs your answer",
    ],
    [{ status: "error" }, "failed", "Failed"],
    [working, "working", "Working"],
    [{ queuedWork: "failed" }, "failed", "Message not sent"],
    [{ queuedWork: "waiting" }, "waiting", "Message waiting to send"],
    [{ status: "pending" }, "waiting", "Not started yet"],
  ] as const)(
    "lets what bb knows win over the recap: %o",
    (overrides, state, phrase) => {
      expect(cardStatus(thread("a", overrides), recap("done"))).toEqual({
        state,
        phrase,
      });
    },
  );

  it("says what the work is", () => {
    const phrase = (overrides: Partial<PluginSidebarThread>) =>
      cardStatus(thread("a", { ...working, ...overrides }), null).phrase;
    const activity = thread("a").activity;
    expect(
      phrase({ activity: { ...activity, workflows: 1, backgroundAgents: 3 } }),
    ).toBe("Working, 1 workflow, 3 agents");
    expect(phrase({ activity: { ...activity, planMode: 1 } })).toBe("Planning");
    expect(
      phrase({ indicatorLabel: "Retrying automatically · attempt 2/8" }),
    ).toBe("Retrying automatically · attempt 2/8");
  });
});

describe("child threads", () => {
  const children = [
    thread("shipped"),
    thread("finished"),
    thread("waits"),
    thread("works", working),
    thread("review"),
    thread("broke", { status: "error" }),
    thread("asks"),
  ];
  const recaps = {
    shipped: recap("done", "Export shipped"),
    waits: recap("waiting"),
    review: recap("look"),
    asks: recap("needs_you"),
  };

  it("orders by urgency, and counts finished and judged-done children together", () => {
    const rows = childRows(children, recaps);
    expect(rows.map((row) => row.thread.id)).toEqual([
      "asks",
      "broke",
      "review",
      "works",
      "waits",
      "finished",
      "shipped",
    ]);
    expect(rows.at(-2)?.status).toEqual(finished);
    expect(rows.at(-1)?.status.phrase).toBe("Export shipped");
    expect(summaryParts(rows).join(", ")).toBe(
      "1 needs you, 1 failed, 1 to review, 1 working, 1 waiting, 2 done",
    );
  });

  it("folds a long list but keeps urgent and open threads in view", () => {
    const many = Array.from({ length: 7 }, (_, index) =>
      thread(`w${index}`, working),
    );
    const rows = childRows([...many, thread("d1"), thread("d2")], {});
    const { shown, rest } = splitChildRows(rows, "d2");
    expect(shown.map((row) => row.thread.id)).toEqual([
      "w0",
      "w1",
      "w2",
      "w3",
      "d2",
    ]);
    expect(summaryParts(rest, true)).toEqual(["3 more working", "1 done"]);

    const asking = Array.from({ length: 6 }, (_, index) =>
      thread(`q${index}`, { hasPendingInteraction: true }),
    );
    const urgent = splitChildRows(childRows([...many, ...asking], {}), null);
    expect(urgent.shown).toHaveLength(6);
    expect(summaryParts(urgent.shown)).toEqual(["6 need you"]);
    expect(splitChildRows(rows.slice(0, 5), null).rest).toEqual([]);
  });
});

it("sorts by need, counting child threads, with finished threads before done ones", () => {
  const threads = [
    thread("done", { latestAttentionAt: 900 }),
    thread("plain"),
    thread("parent"),
    thread("review"),
  ];
  const nested = new Map([
    ["parent", [thread("child", { hasPendingInteraction: true })]],
  ]);
  expect(
    sortByNeed(threads, nested, {
      done: recap("done"),
      review: recap("look"),
    }).map(({ id }) => id),
  ).toEqual(["parent", "review", "plain", "done"]);
});

it("names a machine or branch only when it is unusual for the project", () => {
  const at = (id: string, host: string, branchName: string | null) =>
    thread(id, {
      host: { id: host, name: host, experimental_icon: "Laptop" },
      environment: {
        id: null,
        name: null,
        branchName,
        path: null,
        isWorktree: null,
        providerId: null,
        workspaceDisplayKind: null,
      },
    });
  const threads = [
    at("a", "Windows", "main"),
    at("b", "Windows", "main"),
    at("c", "Mac", "main"),
    at("d", "Windows", "fix"),
    at("e", "Windows", null),
  ];
  const usual = usualPlaces(threads).get("proj")!;
  expect(threads.map((entry) => placeOf(entry, usual).unusual)).toEqual([
    "",
    "",
    "Mac",
    "fix",
    "",
  ]);
  expect(placeOf(threads[2]!, usual).full).toBe("Mac · main");
  const branches = [at("a", "Windows", "one"), at("b", "Windows", "two")];
  expect(usualPlaces(branches).get("proj")).toEqual({
    host: "Windows",
    branch: null,
  });
});
