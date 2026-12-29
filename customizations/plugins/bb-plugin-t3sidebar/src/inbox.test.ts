import { describe, expect, it } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import {
  createChildThreadIndex,
  filterByProject,
  hideChildrenOfVisibleParents,
  hydrateSettledThread,
  mergeSettledThreads,
  partitionPinned,
  collectSettledSnapshots,
  recentSettledSnapshots,
  snapshotFromThread,
  sortByCreatedAtDescending,
  threadDisplayTitle,
  visibleInboxThreads,
  RECENT_SETTLED_LIMIT,
  type SettledThreadSnapshot,
} from "./inbox";

function thread(
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id: "thr_1",
    projectId: "proj_1",
    title: "A thread",
    titleFallback: null,
    displayTitle: "A thread",
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    pinnedAt: null,
    pinSortKey: null,
    archivedAt: null,
    href: "/projects/proj_1/threads/thr_1",
    isHidden: false,
    parentThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    isArchived: false,
    environment: null,
    host: null,
    experimental_workEnvironmentIds: [],
    createdAt: 100,
    updatedAt: 100,
    lastReadAt: 100,
    latestAttentionAt: 100,
    experimental_statusChangedAt: 100,
    ...overrides,
  };
}

describe("sortByCreatedAtDescending", () => {
  it("puts the newest thread first", () => {
    const ordered = sortByCreatedAtDescending([
      thread({ id: "a", createdAt: 1 }),
      thread({ id: "b", createdAt: 3 }),
      thread({ id: "c", createdAt: 2 }),
    ]);
    expect(ordered.map((t) => t.id)).toEqual(["b", "c", "a"]);
  });

  it("ignores activity and update time", () => {
    const before = [
      thread({ id: "a", createdAt: 2, updatedAt: 1 }),
      thread({ id: "b", createdAt: 1, updatedAt: 999, indicator: "runtime" }),
    ];
    expect(sortByCreatedAtDescending(before).map((t) => t.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("breaks ties on id so the order is stable", () => {
    const ordered = sortByCreatedAtDescending([
      thread({ id: "b", createdAt: 5 }),
      thread({ id: "a", createdAt: 5 }),
    ]);
    expect(ordered.map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("does not mutate its input", () => {
    const input = [
      thread({ id: "a", createdAt: 1 }),
      thread({ id: "b", createdAt: 2 }),
    ];
    sortByCreatedAtDescending(input);
    expect(input.map((t) => t.id)).toEqual(["a", "b"]);
  });
});

describe("threadDisplayTitle", () => {
  it("prefers the title, then the fallback, then a placeholder", () => {
    expect(threadDisplayTitle(thread({ title: "Real" }))).toBe("Real");
    expect(
      threadDisplayTitle(thread({ title: null, titleFallback: "Fallback" })),
    ).toBe("Fallback");
    expect(
      threadDisplayTitle(thread({ title: null, titleFallback: null })),
    ).toBe("Untitled thread");
  });

  it("treats a whitespace-only title as absent", () => {
    expect(
      threadDisplayTitle(thread({ title: "   ", titleFallback: "Fallback" })),
    ).toBe("Fallback");
  });
});

describe("filtering", () => {
  it("scopes to one project, or to all", () => {
    const threads = [
      thread({ id: "a", projectId: "p1" }),
      thread({ id: "b", projectId: "p2" }),
    ];
    expect(filterByProject(threads, "p1").map((t) => t.id)).toEqual(["a"]);
    expect(filterByProject(threads, null)).toHaveLength(2);
  });

  it("drops archived threads", () => {
    const threads = [
      thread({ id: "a" }),
      thread({ id: "b", isArchived: true }),
    ];
    expect(visibleInboxThreads(threads).map((t) => t.id)).toEqual(["a"]);
  });

  it("splits pinned from the rest, keeping order", () => {
    const { pinned, inbox } = partitionPinned([
      thread({ id: "a" }),
      thread({ id: "b", isPinned: true }),
      thread({ id: "c" }),
    ]);
    expect(pinned.map((t) => t.id)).toEqual(["b"]);
    expect(inbox.map((t) => t.id)).toEqual(["a", "c"]);
  });
});

describe("child threads", () => {
  it("hides a child whose parent is on screen", () => {
    const visible = hideChildrenOfVisibleParents([
      thread({ id: "parent" }),
      thread({ id: "child", parentThreadId: "parent" }),
    ]);
    expect(visible.map((t) => t.id)).toEqual(["parent"]);
  });

  it("keeps a child whose parent is not on screen", () => {
    const visible = hideChildrenOfVisibleParents([
      thread({ id: "child", parentThreadId: "archived-parent" }),
    ]);
    expect(visible.map((t) => t.id)).toEqual(["child"]);
  });

  it("lists a thread's children oldest first", () => {
    const children = createChildThreadIndex()([
      thread({ id: "parent" }),
      thread({ id: "b", parentThreadId: "parent", createdAt: 20 }),
      thread({ id: "a", parentThreadId: "parent", createdAt: 10 }),
      thread({ id: "other", parentThreadId: "elsewhere" }),
    ]);
    expect(children.get("parent")?.map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("lists deeper threads under every thread above them", () => {
    const children = createChildThreadIndex()([
      thread({ id: "top" }),
      thread({ id: "middle", parentThreadId: "top", createdAt: 1 }),
      thread({ id: "deep", parentThreadId: "middle", createdAt: 2 }),
      thread({ id: "loop", parentThreadId: "loop" }),
    ]);
    expect(children.get("top")?.map((t) => t.id)).toEqual(["middle", "deep"]);
    expect(children.get("middle")?.map((t) => t.id)).toEqual(["deep"]);
    expect(children.has("loop")).toBe(false);
  });

  it("keeps a child list's identity until one of its threads changes", () => {
    const a = thread({ id: "a", parentThreadId: "p1" });
    const b = thread({ id: "b", parentThreadId: "p2" });
    const index = createChildThreadIndex();
    const before = index([a, b]);
    const after = index([{ ...a, isUnread: true }, b]);
    expect(after.get("p2")).toBe(before.get("p2"));
    expect(after.get("p1")?.[0]?.isUnread).toBe(true);
  });
});

describe("hydrateSettledThread", () => {
  it("rebuilds a quiet archived row from a snapshot", () => {
    const hydrated = hydrateSettledThread({
      id: "thr_old",
      projectId: "proj_1",
      title: "Done",
      titleFallback: null,
      parentThreadId: null,
      providerId: "codex",
      createdAt: 10,
      updatedAt: 20,
      latestAttentionAt: 20,
      parkedAt: 20,
    });
    expect(hydrated.id).toBe("thr_old");
    expect(hydrated.title).toBe("Done");
    expect(hydrated.isArchived).toBe(true);
    expect(hydrated.indicator).toBe("none");
    expect(hydrated.activity.workflows).toBe(0);
  });
});

describe("snapshotFromThread", () => {
  it("fills nullable fields the list sometimes omits", () => {
    const snapshot = snapshotFromThread({
      id: "thr_old",
      projectId: "proj_1",
      providerId: "pi",
      createdAt: 1,
      updatedAt: 2,
      latestAttentionAt: 2,
    });
    expect(snapshot).toEqual({
      id: "thr_old",
      projectId: "proj_1",
      title: null,
      titleFallback: null,
      parentThreadId: null,
      providerId: "pi",
      createdAt: 1,
      updatedAt: 2,
      latestAttentionAt: 2,
      parkedAt: 2,
    });
  });

  it("skips a thread missing the fields a row needs", () => {
    expect(
      snapshotFromThread({
        id: "",
        projectId: "proj_1",
        providerId: "pi",
        createdAt: 1,
        updatedAt: 2,
        latestAttentionAt: 2,
      }),
    ).toBeNull();
  });
});

describe("recentSettledSnapshots", () => {
  it("returns newest settled bodies and skips rows with no snapshot", () => {
    const snapshots = recentSettledSnapshots([
      {
        settledAt: 1,
        snapshot: {
          id: "old",
          projectId: "p",
          title: "Old",
          titleFallback: null,
          parentThreadId: null,
          providerId: "pi",
          createdAt: 1,
          updatedAt: 1,
          latestAttentionAt: 1,
          parkedAt: 1,
        },
      },
      { settledAt: 3, snapshot: null },
      {
        settledAt: 2,
        snapshot: {
          id: "new",
          projectId: "p",
          title: "New",
          titleFallback: null,
          parentThreadId: null,
          providerId: "pi",
          createdAt: 2,
          updatedAt: 2,
          latestAttentionAt: 2,
          parkedAt: 2,
        },
      },
      { settledAt: null, snapshot: null },
    ]);
    expect(snapshots.map((row) => row.id)).toEqual(["new", "old"]);
  });
});

describe("collectSettledSnapshots", () => {
  const snap = (id: string, parkedAt: number): SettledThreadSnapshot => ({
    id,
    projectId: "p",
    title: id,
    titleFallback: null,
    parentThreadId: null,
    providerId: "pi",
    createdAt: parkedAt,
    updatedAt: parkedAt,
    latestAttentionAt: parkedAt,
    parkedAt,
  });

  it("lets the archived list win over a stored body", () => {
    const merged = collectSettledSnapshots(
      [snap("a", 3)],
      [{ settledAt: 1, snapshot: { ...snap("a", 1), title: "stale" } }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.title).toBe("a");
  });

  it("keeps stored snapshots the archived list did not return", () => {
    const merged = collectSettledSnapshots(
      [snap("live", 5)],
      [{ settledAt: 2, snapshot: snap("stored", 2) }],
    );
    expect(merged.map((row) => row.id)).toEqual(["live", "stored"]);
  });

  it("returns listed snapshots even when the store has no bodies", () => {
    const merged = collectSettledSnapshots(
      [snap("fresh", 9)],
      [{ settledAt: 4, snapshot: null }],
    );
    expect(merged.map((row) => row.id)).toEqual(["fresh"]);
  });
});

describe("mergeSettledThreads", () => {
  const settledAt = (id: string) => ({ a: 3, b: 2, c: 1 })[id] ?? null;

  it("lets a live row win over its archived snapshot", () => {
    const merged = mergeSettledThreads(
      [thread({ id: "a", title: "Live" })],
      [thread({ id: "a", title: "Snap", isArchived: true })],
      settledAt,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.title).toBe("Live");
  });

  it("parks newest first and keeps only the recent cap", () => {
    const archived = Array.from({ length: RECENT_SETTLED_LIMIT + 5 }, (_, i) =>
      thread({
        id: `thr_${String(i).padStart(2, "0")}`,
        createdAt: i,
      }),
    );
    const merged = mergeSettledThreads([], archived, (id) => {
      const n = Number(id.slice(4));
      return n;
    });
    expect(merged).toHaveLength(RECENT_SETTLED_LIMIT);
    expect(merged[0]?.id).toBe(
      `thr_${String(RECENT_SETTLED_LIMIT + 4).padStart(2, "0")}`,
    );
  });
});
