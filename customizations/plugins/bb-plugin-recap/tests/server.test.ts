import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import plugin from "../src/server.ts";
import type { Recap, RecapSettings } from "../src/server.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function createHarness(options: {
  timeline?: (args: { threadId: string; beforeAnchorSeq?: string }) => Promise<unknown>;
  wait?: (threadId: string) => Promise<void>;
  database?: Database.Database;
  listThreads?: (args: { parentThreadId?: string }) => Promise<unknown[]>;
  onDelete?: (threadId: string) => void;
  permissionModes?: string[];
  output?: string;
  environmentId?: string;
  storedModel?: { providerId: string; model: string; reasoningLevel: string } | null;
  catalogs?: Record<string, Array<{ model: string; isDefault?: boolean }>>;
} = {}) {
  const db = options.database ?? new Database(":memory:");
  const settings = { auto: true, autoCleanup: true, afterSeconds: 86_400, minTurns: 1, maxConcurrent: 1, prompt: "Return a recap." } as RecapSettings;
  const events = new Map<string, (payload: unknown) => void>();
  const spawned: Array<{ providerId: string; model: string; prompt: string; reasoningLevel: string; serviceTier?: string; permissionMode: string; projectId: string; environment: unknown }> = [];
  const deleted: string[] = [];
  const invalidated: string[] = [];
  let dispose!: () => Promise<void>;
  let cli!: (argv: string[], context: { threadId?: string }) => Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
  let handlers!: {
    recap_generate: (input: { threadId: string; automatic: boolean }) => Promise<{ recap: Recap | null; reason: string | null }>;
    recap_get: (input: { threadId: string }) => Promise<{ recap: Recap | null; generating: boolean }>;
    recap_statuses: (input: { keys: string[] }) => Promise<Record<string, { state: string; phrase: string; generatedAt: number } | null>>;
    recap_settings_get: () => Promise<RecapSettings>;
    recap_settings_set: (input: RecapSettings) => Promise<RecapSettings>;
  };
  const thread = (id: string) => ({ id, projectId: "p", environmentId: options.environmentId ?? null, providerId: "p", status: "idle", visibility: "visible" as const, originPluginId: null, originKind: null, parentThreadId: null as string | null });
  const bb = {
    pluginId: "bb-recap",
    storage: {
      database: () => db,
      migrate: (_: unknown, statements: string[]) => statements.forEach((statement) => db.exec(statement)),
      kv: { get: async (key: string) => key === "settings" ? settings : options.storedModel === undefined ? { providerId: "p", model: "m", reasoningLevel: "low" } : options.storedModel, set: async () => {} },
    },
    sdk: {
      subscribe: () => () => {},
      projects: { list: async () => [{ id: "p", kind: "standard" }, { id: "personal", kind: "personal" }] },
      environments: { get: async ({ environmentId }: { environmentId: string }) => ({ id: environmentId, hostId: `host-of-${environmentId}` }) },
      threads: {
        get: async ({ threadId }: { threadId: string }) => /^\d+$/.test(threadId)
          ? { ...thread(threadId), title: "Recap worker", visibility: "hidden" as const, originPluginId: "bb-recap", sourceThreadId: null, pinnedAt: null, deletedAt: null, activeBackgroundAgentCount: 0, queuedMessageCount: 0, environmentId: null }
          : thread(threadId),
        list: async (args: { parentThreadId?: string }) => (options.listThreads ?? (async () => []))(args),
        timeline: options.timeline ?? (async ({ threadId }: { threadId: string }) => ({
          rows: [{ id: `${threadId}-user`, kind: "conversation", role: "user", threadId, text: "Work" }],
          timelinePage: { olderCursor: null },
        })),
        spawn: async (input: (typeof spawned)[number]) => { spawned.push(input); return { id: String(spawned.length) }; },
        wait: async ({ threadId }: { threadId: string }) => { await options.wait?.(threadId); return {}; },
        output: async () => ({ output: options.output ?? "We did work." }), archive: async () => {}, stop: async () => {},
        events: { list: async () => [{}] },
        experimental_listDescendants: async ({ threadIds: [threadId] }: { threadIds: string[] }) => ({ threads: [{ threadId, descendantIds: [] }] }),
        experimental_listCascade: async () => ({ threads: [] }),
        delete: async ({ threadId }: { threadId: string }) => { options.onDelete?.(threadId); deleted.push(threadId); },
      },
      system: { executionOptions: async () => ({ models: (options.catalogs?.p ?? []).map((entry) => ({ model: entry.model, isDefault: entry.isDefault ?? false, routeProviderId: "p", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], defaultReasoningEffort: "high" })), providers: [{ id: "p", available: true }] }) },
      providers: { models: async ({ providerId }: { providerId: string }) => ({ models: (options.catalogs?.[providerId] ?? [{ model: "m" }]).map((entry) => ({ id: entry.model, isDefault: entry.isDefault ?? false, model: entry.model, supportedReasoningEfforts: [{ reasoningEffort: "low" }], defaultReasoningEffort: "low" })), providers: [{ id: providerId, capabilities: { permissionModes: options.permissionModes ?? ["accept-edits", "auto", "full"] } }] }) },
    },
    background: { service: () => {} },
    rpc: { register: (_: unknown, registered: typeof handlers) => { handlers = registered; }, experimental_invalidate: (tags: string[]) => { invalidated.push(...tags); } },
    cli: { register: (command: { run: typeof cli }) => { cli = command.run; } }, events: { on: (name: string, callback: (payload: unknown) => void) => { events.set(name, callback); } },
    realtime: { publish: () => {} }, log: { info: () => {}, warn: () => {} }, onDispose: (callback: typeof dispose) => { dispose = callback; },
  } as unknown as BbPluginApi;
  await plugin(bb);
  return {
    db,
    settings,
    handlers,
    spawned,
    deleted,
    invalidated,
    activate: (id: string) => events.get("thread.active")?.({ thread: { ...thread(id), status: "running" } }),
    idle: (id: string) => events.get("thread.idle")?.({ thread: thread(id) }),
    cli: (argv: string[]) => cli(argv, {}),
    emit: (name: string, payload: { thread: Record<string, unknown> }) => events.get(name)?.(payload),
    close: async () => { await dispose(); db.close(); },
  };
}

for (const environmentId of [undefined, "env-1"]) {
  test(`runs the worker in an empty personal workspace on the thread's machine: ${environmentId ?? "no environment"}`, async () => {
    const harness = await createHarness({ environmentId });
    try {
      const result = await harness.handlers.recap_generate({ threadId: "A", automatic: false });
      assert.ok(result.recap);
      assert.equal(harness.spawned[0].projectId, "personal");
      assert.deepEqual(harness.spawned[0].environment, {
        type: "host",
        ...(environmentId ? { hostId: `host-of-${environmentId}` } : {}),
        workspace: { type: "personal" },
      });
    } finally {
      await harness.close();
    }
  });
}

for (const [models, expected] of [
  [["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"], "claude-haiku-5-5"],
  [["gpt-6.3-astra", "gpt-6-luna"], "gpt-6-luna"],
  [["gemini-pro", "administrator"], "gemini-pro"],
] as const) {
  test(`without a chosen model, recaps use ${expected}`, async () => {
    const harness = await createHarness({ storedModel: null, catalogs: { p: models.map((model, index) => ({ model, isDefault: index === 0 })) } });
    try {
      assert.ok((await harness.handlers.recap_generate({ threadId: "A", automatic: true })).recap);
      assert.equal(harness.spawned[0].model, expected);
      assert.equal(harness.spawned[0].reasoningLevel, "low");
    } finally {
      await harness.close();
    }
  });
}

for (const [modes, expected] of [[["accept-edits", "auto", "full"], "accept-edits"], [["full"], "full"]] as const) {
  test(`spawns the worker in the most restricted mode the provider supports: ${modes.join(", ")}`, async () => {
    const harness = await createHarness({ permissionModes: [...modes] });
    try {
      const result = await harness.handlers.recap_generate({ threadId: "A", automatic: false });
      assert.ok(result.recap);
      assert.equal(harness.spawned[0].permissionMode, expected);
    } finally {
      await harness.close();
    }
  });
}

test("the worker is deleted only after its summary is stored, which stays readable", async () => {
  let storedAtDelete: unknown = null;
  const database = new Database(":memory:");
  const harness = await createHarness({
    database,
    onDelete: () => { storedAtDelete = database.prepare("select summary from recaps where thread_id = 'A'").pluck().get(); },
  });
  try {
    await harness.handlers.recap_generate({ threadId: "A", automatic: false });
    assert.equal(storedAtDelete, "We did work.");
    assert.deepEqual(harness.deleted, ["1"]);
    assert.equal((await harness.handlers.recap_get({ threadId: "A" })).recap?.summary, "We did work.");
  } finally {
    await harness.close();
  }
});

test("a failed attempt deletes its worker, and a failed delete keeps the summary", async () => {
  const failing = await createHarness({ wait: async () => { throw new Error("turn failed"); } });
  try {
    await assert.rejects(failing.handlers.recap_generate({ threadId: "A", automatic: false }), /turn failed/);
    assert.deepEqual(failing.deleted, ["1"]);
  } finally {
    await failing.close();
  }
  const offline = await createHarness({ onDelete: () => { throw new Error("machine is offline"); } });
  try {
    const { recap } = await offline.handlers.recap_generate({ threadId: "A", automatic: false });
    assert.equal(recap?.summary, "We did work.");
    assert.deepEqual(offline.deleted, []);
  } finally {
    await offline.close();
  }
});

test("a removed recap model fails with a clear message instead of running another model", async () => {
  const harness = await createHarness({
    storedModel: { providerId: "pi", model: "retired", reasoningLevel: "low" },
    catalogs: { pi: [{ model: "expensive", isDefault: true }] },
  });
  try {
    await assert.rejects(
      harness.handlers.recap_generate({ threadId: "A", automatic: false }),
      /retired is no longer available from pi\. Choose another model in Recap settings\./,
    );
    assert.equal(harness.spawned.length, 0);
  } finally {
    await harness.close();
  }
});

test("disabling automatic recaps prevents queued requests from spawning", async () => {
  const started = deferred();
  const release = deferred();
  const harness = await createHarness({ wait: async (id) => { if (id === "1") { started.resolve(); await release.promise; } } });
  try {
    const first = harness.handlers.recap_generate({ threadId: "A", automatic: true });
    await started.promise;
    const queued = harness.handlers.recap_generate({ threadId: "B", automatic: true });
    assert.equal((await harness.handlers.recap_get({ threadId: "B" })).generating, true);
    await harness.handlers.recap_settings_set({ ...harness.settings, auto: false });
    release.resolve();
    await first;
    const stopped = await queued;
    assert.equal(harness.spawned.length, 1);
    assert.equal(stopped.reason, "automatic_disabled");
    const manual = await harness.handlers.recap_generate({ threadId: "B", automatic: false });
    assert.ok(manual.recap);
    assert.equal(harness.spawned.length, 2);
  } finally {
    release.resolve();
    await harness.close();
  }
});

test("pagination cannot skip new requests when older pages drop out of the window", async () => {
  let pageCount = 21;
  const harness = await createHarness({ timeline: async ({ beforeAnchorSeq }) => {
    const page = beforeAnchorSeq === undefined ? pageCount : Number(beforeAnchorSeq) - 1;
    return {
      rows: Array.from({ length: 50 }, (_, index) => ({ id: `page-${page}-${index}`, kind: "conversation", threadId: "source", role: index === 0 && page !== 2 ? "user" : "assistant", text: index === 0 && page !== 2 ? `New request ${page}` : `Activity ${page}.${index}` })),
      timelinePage: { olderCursor: page > 1 ? { anchorId: `page-${page}`, anchorSeq: page } : null },
    };
  } });
  try {
    await harness.handlers.recap_settings_set({ ...harness.settings, auto: false });
    await harness.handlers.recap_generate({ threadId: "source", automatic: false });
    pageCount = 23;
    harness.activate("source");
    await harness.handlers.recap_generate({ threadId: "source", automatic: false });
    assert.match(harness.spawned[1].prompt, /<previous-recap>/);
    assert.match(harness.spawned[1].prompt, /New request 22/);
    assert.match(harness.spawned[1].prompt, /New request 23/);
    assert.doesNotMatch(harness.spawned[1].prompt, /New request 21/);
    await harness.handlers.recap_settings_set({ ...harness.settings, auto: true });
    pageCount = 25;
    harness.activate("source");
    await harness.handlers.recap_generate({ threadId: "source", automatic: true });
    assert.equal(harness.spawned.length, 3);
    assert.match(harness.spawned[2].prompt, /New request 24/);
    assert.match(harness.spawned[2].prompt, /New request 25/);
  } finally {
    await harness.close();
  }
});

test("cursor migration preserves recaps from an existing database", async () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE recaps (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, summary TEXT NOT NULL, automatic INTEGER NOT NULL, generated_at INTEGER NOT NULL, turns INTEGER NOT NULL, model TEXT NOT NULL, suppressed INTEGER NOT NULL DEFAULT 0)`);
  db.prepare("INSERT INTO recaps VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("legacy", "source", "Earlier decisions", 0, 100, 4, "p/m", 0);
  const harness = await createHarness({ database: db });
  try {
    assert.equal((db.prepare("SELECT last_user_row_id FROM recaps WHERE id = 'legacy'").get() as { last_user_row_id: null }).last_user_row_id, null);
    await harness.handlers.recap_settings_set({ ...harness.settings, auto: false });
    const generated = await harness.handlers.recap_generate({ threadId: "source", automatic: false });
    assert.match(harness.spawned[0].prompt, /Earlier decisions/);
    assert.equal(generated.recap?.lastUserRowId, "source-user");
  } finally {
    await harness.close();
  }
});

test("does not submit a transcript if its thread is hidden during model lookup", async () => {
  let visibility: "visible" | "hidden" = "visible";
  let notifyThreadChanged: (() => void) | undefined;
  let startModelLookup!: () => void;
  let finishModelLookup!: () => void;
  const modelLookupStarted = new Promise<void>((resolve) => {
    startModelLookup = resolve;
  });
  const modelLookupGate = new Promise<void>((resolve) => {
    finishModelLookup = resolve;
  });
  const db = new Database(":memory:");
  const disposers: Array<() => void | Promise<void>> = [];
  const spawned: unknown[] = [];
  let handlers: any;
  const thread = (threadId: string) => ({
    id: threadId,
    projectId: "test-project",
    environmentId: null,
    providerId: "test-provider",
    status: "idle",
    visibility,
    originPluginId: null,
  });
  const bb = {
    pluginId: "bb-recap",
    storage: {
      database: () => db,
      migrate: (_database: Database.Database, statements: string[]) => {
        for (const statement of statements) db.exec(statement);
      },
      kv: {
        get: async () => undefined,
        set: async () => undefined,
      },
    },
    sdk: {
      subscribe: ({ callback }: any) => {
        notifyThreadChanged = () =>
          callback({
            entity: "thread",
            type: "changed",
            id: "source-thread",
            changes: ["title-changed"],
          });
        return () => {
          notifyThreadChanged = undefined;
        };
      },
      threads: {
        get: async ({ threadId }: { threadId: string }) => thread(threadId),
        list: async () => [],
        timeline: async () => ({
          rows: [
            {
              kind: "conversation",
              role: "user",
              threadId: "source-thread",
              text: "Private discussion",
            },
          ],
          timelinePage: { olderCursor: null },
        }),
        spawn: async () => {
          spawned.push(true);
          return { id: "recap-worker" };
        },
        wait: async () => ({}),
        output: async () => ({ output: "We discussed a private topic." }),
        archive: async () => ({ ok: true }),
        stop: async () => ({ ok: true }),
      },
      system: {
        executionOptions: async () => ({
          models: [
            {
              isDefault: true,
              routeProviderId: "test-provider",
              model: "test-model",
              supportedReasoningEfforts: [{ reasoningEffort: "low" }],
              defaultReasoningEffort: "low",
            },
          ],
          providers: [{ id: "test-provider", available: true }],
        }),
      },
      providers: {
        models: async () => {
          startModelLookup();
          await modelLookupGate;
          return {
            models: [
              {
                id: "test-model",
                model: "test-model",
                isDefault: true,
                supportedReasoningEfforts: [{ reasoningEffort: "low" }],
                defaultReasoningEffort: "low",
              },
            ],
            providers: [{ id: "test-provider", serviceTiers: [] }],
          };
        },
      },
    },
    rpc: {
      register: (_contract: unknown, registeredHandlers: unknown) => {
        handlers = registeredHandlers;
      },
    },
    background: { service: () => undefined },
    cli: { register: () => undefined },
    events: { on: () => undefined },
    realtime: { publish: () => undefined },
    log: { info: () => undefined, warn: () => undefined },
    onDispose: (dispose: () => void | Promise<void>) => {
      disposers.push(dispose);
    },
  } as unknown as BbPluginApi;

  await plugin(bb);
  try {
    const generation = handlers.recap_generate({
      threadId: "source-thread",
      automatic: false,
    });
    await modelLookupStarted;
    visibility = "hidden";
    notifyThreadChanged?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    finishModelLookup();

    const result = await generation;
    assert.ok(["hidden_thread", "aborted"].includes(result.reason));
    assert.equal(result.generated, false);
    assert.equal(spawned.length, 0);
  } finally {
    for (const dispose of disposers.reverse()) await dispose();
    db.close();
  }
});

function listedChild(overrides: Record<string, unknown> = {}) {
  return {
    id: "child",
    status: "active",
    visibility: "hidden",
    originKind: null,
    originPluginId: null,
    parentThreadId: "parent",
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

async function waitFor(predicate: () => boolean | Promise<boolean>) {
  const started = Date.now();
  while (Date.now() - started < 1_000) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("timed out waiting for recap state");
}

test("a running child thread keeps its parent active", async () => {
  let children = [listedChild()];
  const harness = await createHarness({
    listThreads: async ({ parentThreadId }) =>
      children.filter((child) => child.parentThreadId === parentThreadId),
  });
  try {
    await assert.rejects(
      harness.handlers.recap_generate({ threadId: "parent", automatic: false }),
      /Running child threads keep it active/,
    );
    assert.equal(harness.spawned.length, 0);

    children = [listedChild({ status: "idle" })];
    assert.ok((await harness.handlers.recap_generate({ threadId: "parent", automatic: false })).recap);

    children = [listedChild({ id: "worker", status: "active", originPluginId: "bb-recap" })];
    harness.activate("parent");
    assert.ok((await harness.handlers.recap_generate({ threadId: "parent", automatic: false })).recap);

    children = [listedChild({ status: "active", originKind: "fork" })];
    harness.activate("parent");
    assert.ok((await harness.handlers.recap_generate({ threadId: "parent", automatic: false })).recap);

    children = [listedChild({ status: "active", archivedAt: 1 })];
    harness.activate("parent");
    assert.ok((await harness.handlers.recap_generate({ threadId: "parent", automatic: false })).recap);

    children = [
      listedChild({ id: "mid", status: "idle" }),
      listedChild({ id: "leaf", status: "active", parentThreadId: "mid" }),
    ];
    harness.activate("parent");
    await assert.rejects(
      harness.handlers.recap_generate({ threadId: "parent", automatic: false }),
      /Running child threads keep it active/,
    );
  } finally {
    await harness.close();
  }
});

function idleParent() {
  return {
    id: "parent",
    projectId: "p",
    environmentId: null,
    providerId: "p",
    status: "idle",
    visibility: "visible" as const,
    originPluginId: null,
    originKind: null,
    parentThreadId: null,
  };
}

test("automatic recaps wait until running child threads finish", async () => {
  let children = [listedChild({ status: "active" })];
  const harness = await createHarness({
    listThreads: async ({ parentThreadId }) =>
      children.filter((child) => child.parentThreadId === parentThreadId),
  });
  try {
    await harness.handlers.recap_settings_set({
      ...harness.settings,
      afterSeconds: 0,
      auto: true,
      minTurns: 1,
    });
    harness.emit("thread.idle", { thread: idleParent() });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(harness.spawned.length, 0);

    children = [];
    harness.emit("thread.idle", {
      thread: listedChild({ status: "idle", visibility: "hidden" }),
    });
    await waitFor(() => harness.spawned.length === 1);
  } finally {
    await harness.close();
  }
});

test("a child that starts running cancels an in-flight recap until it finishes", async () => {
  let children: Array<ReturnType<typeof listedChild>> = [];
  const started = deferred();
  const release = deferred();
  const harness = await createHarness({
    listThreads: async ({ parentThreadId }) =>
      children.filter((child) => child.parentThreadId === parentThreadId),
    wait: async (id) => {
      if (id !== "1") return;
      started.resolve();
      await release.promise;
    },
  });
  try {
    await harness.handlers.recap_settings_set({
      ...harness.settings,
      afterSeconds: 0,
      auto: true,
      minTurns: 1,
    });
    harness.emit("thread.idle", { thread: idleParent() });
    await started.promise;
    children = [listedChild({ status: "active" })];
    harness.emit("thread.active", { thread: listedChild({ status: "active" }) });
    release.resolve();
    await waitFor(async () => !(await harness.handlers.recap_get({ threadId: "parent" })).generating);
    assert.equal((await harness.handlers.recap_get({ threadId: "parent" })).recap, null);

    children = [];
    harness.emit("thread.idle", {
      thread: listedChild({ status: "idle", visibility: "hidden" }),
    });
    await waitFor(() => harness.spawned.length === 2);
    await waitFor(async () => (await harness.handlers.recap_get({ threadId: "parent" })).recap !== null);
  } finally {
    release.resolve();
    await harness.close();
  }
});

test("an idle thread gets its automatic recap, readable by the composer and the CLI, with one model call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fetched = t.mock.method(globalThis, "fetch", async () => { throw new Error("no network"); });
  const harness = await createHarness();
  const settle = async () => { for (let turn = 0; turn < 50; turn += 1) await new Promise((done) => setImmediate(done)); };
  try {
    harness.idle("A");
    await settle();
    t.mock.timers.tick(harness.settings.afterSeconds * 1000 - 1);
    await settle();
    assert.equal(harness.spawned.length, 0);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(harness.spawned.length, 1);
    assert.equal(fetched.mock.callCount(), 0);
    assert.equal((await harness.handlers.recap_get({ threadId: "A" })).recap?.summary, "We did work.");
    const shown = await harness.cli(["show", "A"]);
    assert.deepEqual([shown.exitCode, shown.stdout], [0, "We did work."]);
    assert.match((await harness.cli(["list"])).stdout ?? "", /A {2}We did work\./);
    for (const command of ["triage", "later", "wake"]) {
      const gone = await harness.cli([command, "A"]);
      assert.equal(gone.exitCode, 1);
      assert.doesNotMatch(gone.stderr ?? "", /triage/);
    }
  } finally {
    await harness.close();
  }
});

test("one model call stores the recap with its status after its worker is deleted, and the next message clears it", async () => {
  const harness = await createHarness({ output: "The export works again.\nSTATUS needs_you | Which date format?" });
  try {
    const { recap } = await harness.handlers.recap_generate({ threadId: "A", automatic: false });
    assert.equal(harness.spawned.length, 1);
    assert.deepEqual(harness.deleted, ["1"]);
    assert.equal(recap?.summary, "The export works again.");
    assert.deepEqual(await harness.handlers.recap_statuses({ keys: ["A", "B"] }), {
      A: { state: "needs_you", phrase: "Which date format?", generatedAt: recap?.generatedAt },
      B: null,
    });
    assert.equal((await harness.cli(["show", "A"])).stdout, "The export works again.\nNeeds you: Which date format?");
    assert.match((await harness.cli(["list"])).stdout ?? "", /A {2}\[Needs you: Which date format\?\] The export works again\./);
    assert.deepEqual(JSON.parse((await harness.cli(["show", "A", "--json"])).stdout ?? "").status, { state: "needs_you", phrase: "Which date format?" });
    harness.activate("A");
    assert.deepEqual(await harness.handlers.recap_statuses({ keys: ["A"] }), { A: null });
    assert.deepEqual(harness.invalidated, ["recap-status:A", "recap-status:A"]);
    harness.activate("A");
    assert.equal(harness.invalidated.length, 2);
  } finally {
    await harness.close();
  }
});

test("a reply without a valid status still stores the recap", async () => {
  const harness = await createHarness({ output: "The export works again.\nSTATUS unsure" });
  try {
    const { recap } = await harness.handlers.recap_generate({ threadId: "A", automatic: false });
    assert.equal(recap?.summary, "The export works again.");
    assert.equal(recap?.status, null);
    assert.deepEqual(await harness.handlers.recap_statuses({ keys: ["A"] }), { A: null });
    assert.deepEqual(harness.invalidated, []);
  } finally {
    await harness.close();
  }
});
