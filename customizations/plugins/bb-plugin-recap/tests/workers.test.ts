import assert from "node:assert/strict";
import test, { mock } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createRecapWorkers, WORKER_TITLE } from "../src/workers.ts";

type FakeThread = {
  id: string;
  title: string | null;
  visibility: "visible" | "hidden";
  originPluginId: string | null;
  originKind: "fork" | null;
  sourceThreadId: string | null;
  parentThreadId: string | null;
  environmentId: string | null;
  pinnedAt: number | null;
  deletedAt: number | null;
  archivedAt: number | null;
  createdAt: number;
  status: string;
  activeBackgroundAgentCount: number;
  queuedMessageCount: number;
  messages: number;
};

const worker = (id: string, change: Partial<FakeThread> = {}): FakeThread => ({
  id,
  title: WORKER_TITLE,
  visibility: "hidden",
  originPluginId: "bb-recap",
  originKind: null,
  sourceThreadId: null,
  parentThreadId: null,
  environmentId: `env-${id}`,
  pinnedAt: null,
  deletedAt: null,
  archivedAt: 1,
  createdAt: 0,
  status: "idle",
  activeBackgroundAgentCount: 0,
  queuedMessageCount: 0,
  messages: 1,
  ...change,
});

function setup(initial: FakeThread[], stored: Record<string, unknown> = {}) {
  const all = new Map(initial.map((thread) => [thread.id, thread]));
  const kv = new Map(Object.entries(stored));
  const logs: string[] = [];
  const offline = new Set<string>();
  let install: { phase: string } | null = null;
  let beforeDelete: ((id: string) => void) | null = null;
  const live = () => [...all.values()].filter((thread) => thread.deletedAt === null);
  const bb = {
    pluginId: "bb-recap",
    storage: {
      kv: {
        get: async (key: string) => kv.get(key),
        set: async (key: string, value: unknown) => void kv.set(key, value),
      },
    },
    log: {
      info: (line: string) => logs.push(line),
      warn: (line: string) => logs.push(line),
    },
    sdk: {
      system: { privateBuild: async () => ({ install }) },
      threads: {
        get: async ({ threadId }: { threadId: string }) => {
          const thread = all.get(threadId);
          if (!thread) throw new Error("Thread not found");
          return { ...thread };
        },
        list: async (args: {
          originPluginId?: string;
          sourceThreadId?: string;
          environmentId?: string;
          archived?: boolean;
          limit: number;
          offset?: number;
        }) =>
          live()
            .filter(
              (thread) =>
                (args.originPluginId === undefined || thread.originPluginId === args.originPluginId) &&
                (args.archived === undefined || (thread.archivedAt !== null) === args.archived) &&
                (args.sourceThreadId === undefined || thread.sourceThreadId === args.sourceThreadId) &&
                (args.environmentId === undefined || thread.environmentId === args.environmentId),
            )
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(args.offset ?? 0, (args.offset ?? 0) + args.limit)
            .map((thread) => ({ ...thread })),
        experimental_listDescendants: async ({ threadIds }: { threadIds: string[] }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            descendantIds: live().filter((thread) => thread.parentThreadId === threadId).map((thread) => thread.id),
          })),
        }),
        experimental_listCascade: async ({ threadIds }: { threadIds: string[] }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            cascadeThreadIds: live()
              .filter((thread) => thread.parentThreadId === threadId && thread.visibility === "visible")
              .map((thread) => thread.id),
          })),
        }),
        events: {
          list: async ({ threadId, limit }: { threadId: string; limit: number }) =>
            Array.from({ length: Math.min(limit, all.get(threadId)!.messages) }, (_, seq) => ({ seq })),
        },
        archive: async ({ threadId }: { threadId: string }) => {
          all.get(threadId)!.archivedAt = 1;
        },
        stop: async ({ threadId }: { threadId: string }) => {
          all.get(threadId)!.status = "idle";
        },
        delete: async ({ threadId, childThreadsConfirmed }: { threadId: string; childThreadsConfirmed: boolean }) => {
          assert.equal(childThreadsConfirmed, false);
          beforeDelete?.(threadId);
          if (offline.has(threadId)) throw new Error("machine is offline");
          if (live().some((thread) => thread.parentThreadId === threadId))
            throw new Error("child_threads_confirmation_required");
          all.get(threadId)!.deletedAt = 2;
        },
      },
    },
  } as unknown as BbPluginApi;
  return {
    bb,
    kv,
    logs,
    offline,
    workers: createRecapWorkers(bb),
    add: (thread: FakeThread) => void all.set(thread.id, thread),
    left: () => live().map((thread) => thread.id).sort(),
    finishInstall: () => void (install = { phase: "done" }),
    onDelete: (run: (id: string) => void) => void (beforeDelete = run),
  };
}

const backedUp = { since: 0, backedUp: true };
const never = new AbortController().signal;

test("cleanup deletes plain workers and leaves every worker that is anything more", async () => {
  const kept = [
    worker("parent"),
    worker("chat", { parentThreadId: "parent", visibility: "visible", originPluginId: null, title: "Real chat" }),
    worker("forked"),
    worker("fork", { sourceThreadId: "forked", originKind: "fork", visibility: "visible", originPluginId: null, title: "Real fork" }),
    worker("pinned", { pinnedAt: 1 }),
    worker("shown", { visibility: "visible" }),
    worker("running", { status: "active" }),
    worker("starting", { status: "starting" }),
    worker("queued", { queuedMessageCount: 1 }),
    worker("talked-to", { messages: 2 }),
    worker("renamed", { title: "My notes" }),
    worker("other-plugin", { originPluginId: "always-on" }),
    worker("shared-folder", { environmentId: "env-real" }),
    worker("real", { environmentId: "env-real", visibility: "visible", originPluginId: null, title: "Real thread" }),
  ];
  const { workers, left } = setup([...kept, worker("a"), worker("b", { status: "error" }), worker("c", { messages: 0, environmentId: null })]);
  const outcome = await workers.pass(backedUp, never);
  assert.deepEqual(left(), kept.map((thread) => thread.id).sort());
  assert.equal(outcome.deleted, 3);
  assert.equal(outcome.failed, 0);
});

test("a child that appears after the check still blocks the delete", async () => {
  const { workers, left, add, onDelete } = setup([worker("a")]);
  onDelete(() => add(worker("late", { parentThreadId: "a", visibility: "visible", originPluginId: null })));
  assert.equal((await workers.pass(backedUp, never)).deleted, 0);
  assert.deepEqual(left(), ["a", "late"]);
});

test("cleanup reaches every worker past the first page and skips the ones in use", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const many = Array.from({ length: 250 }, (_, index) => worker(`w${index}`, { createdAt: index, archivedAt: index % 3 === 0 ? null : 1, ...(index % 50 === 0 ? { pinnedAt: 1 } : {}) }));
    const { workers, left } = setup([...many, worker("busy")]);
    workers.hold("busy");
    let outcome: Awaited<ReturnType<typeof workers.pass>> | null = null;
    void workers.pass(backedUp, never).then((value) => (outcome = value));
    while (outcome === null) {
      await new Promise((resolve) => setImmediate(resolve));
      mock.timers.tick(10_000);
    }
    assert.deepEqual(left(), ["busy", "w0", "w100", "w150", "w200", "w50"]);
  } finally {
    mock.timers.reset();
  }
});

test("cleanup stops after repeated errors and a later pass finishes", async () => {
  const names = Array.from({ length: 9 }, (_, index) => `w${index}`);
  const { workers, left, offline } = setup(names.map((name) => worker(name)));
  for (const name of names) offline.add(name);
  const outcome = await workers.pass(backedUp, never);
  assert.deepEqual({ failed: outcome.failed, stopped: outcome.stopped }, { failed: 5, stopped: true });
  assert.equal(left().length, 9);
  offline.clear();
  await workers.pass(backedUp, never);
  assert.deepEqual(left(), []);
});

test("a worker that cannot be deleted yet is archived, then deleted by the next pass", async () => {
  const { bb, workers, left, offline } = setup([worker("new", { createdAt: 10, archivedAt: null })]);
  offline.add("new");
  await workers.finish("new");
  assert.deepEqual(left(), ["new"]);
  assert.equal((await bb.sdk.threads.get({ threadId: "new" })).archivedAt, 1);
  offline.clear();
  await workers.pass({ since: 5, backedUp: false }, never);
  assert.deepEqual(left(), []);
});

test("an aborted worker is stopped and then deleted", async () => {
  const { workers, left } = setup([worker("new", { status: "active", archivedAt: null })]);
  await workers.finish("new");
  assert.deepEqual(left(), []);
});

test("old workers wait for an installed build, and so for its backup; newer leftovers do not", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const controller = new AbortController();
  const settle = async () => {
    for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const minute = async () => {
    mock.timers.tick(60_000);
    await settle();
  };
  try {
    const { bb, kv, logs, left, add, finishInstall } = setup([worker("old")]);
    const done = createRecapWorkers(bb).start(controller.signal);
    await settle();
    add(worker("left-by-a-crash", { createdAt: Date.now() }));
    await minute();
    assert.deepEqual(left(), ["old"]);
    finishInstall();
    await minute();
    assert.deepEqual(left(), []);
    assert.deepEqual(kv.get("worker-cleanup"), { since: 1_000_000, backedUp: true });
    assert.equal(logs.length, 2);
    controller.abort();
    await done;
  } finally {
    controller.abort();
    mock.timers.reset();
  }
});
