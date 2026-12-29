import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createConnection,
  migrate,
  createProject,
  getProject,
  updateProject,
  upsertHost,
  noopNotifier,
} from "@bb/db";
import {
  createFakePluginHost,
  makeHostResponse,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server";
import { migrateFavorites } from "./lib/favorites";

describe("project board persistence", () => {
  it("carries old stars into shared priorities once, preserves superstars, and persists tier changes", async () => {
    const db = createConnection(":memory:");
    migrate(db);
    const host = upsertHost(db, noopNotifier, {
      name: "test",
      type: "persistent",
    });
    const first = createProject(db, noopNotifier, {
      name: "First",
      source: { type: "local_path", hostId: host.id, path: "/tmp/first" },
    }).project;
    const second = createProject(db, noopNotifier, {
      name: "Second",
      source: { type: "local_path", hostId: host.id, path: "/tmp/second" },
    }).project;
    updateProject(db, noopNotifier, second.id, { priority: 2 });
    let { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          get: async ({ projectId }) => getProject(db, projectId),
          list: async () =>
            [first.id, second.id].map((id) => ({
              ...getProject(db, id)!,
              sources: [],
            })),
          update: async ({ projectId, priority, hidden }) =>
            updateProject(db, noopNotifier, projectId, {
              ...(priority === undefined ? {} : { priority }),
              ...(hidden === undefined ? {} : { hidden }),
            }),
        },
      },
    });
    try {
      await bb.storage.kv.set("starred-project-ids", [first.id, second.id]);
      await bb.storage.kv.set(`hidden-project:${second.id}`, true);
      await bb.storage.kv.set("hidden-project:proj_gone", true);
      await plugin(bb);
      expect(getProject(db, first.id)?.priority).toBe(1);
      expect(getProject(db, second.id)?.priority).toBe(2);
      expect(await bb.storage.kv.get("starred-project-ids")).toBeUndefined();
      expect(getProject(db, second.id)?.hidden).toBe(true);
      expect(getProject(db, first.id)?.hidden).toBe(false);
      expect(await bb.storage.kv.list("hidden-project:")).toEqual([]);
      await harness.behavior.runCli(["show", second.id]);
      await harness.behavior.callRpc("setPriority", {
        projectId: first.id,
        priority: 0,
      });
      ({ bb, harness } = await harness.lifecycle.reload(plugin));
      expect(getProject(db, first.id)?.priority).toBe(0);
      await Promise.all([
        harness.behavior.callRpc("setHidden", {
          projectId: first.id,
          hidden: true,
        }),
        harness.behavior.runCli(["hide", second.id]),
      ]);
      ({ bb, harness } = await harness.lifecycle.reload(plugin));
      expect(await harness.behavior.callRpc("list", {})).toMatchObject({
        cards: [
          { id: second.id, priority: 2, hidden: true },
          { id: first.id, priority: 0, hidden: true },
        ],
      });
      expect(getProject(db, second.id)?.priority).toBe(2);
      await harness.behavior.runCli(["show", second.id]);
      const listing = await harness.behavior.runCli(["list"]);
      expect(listing.exitCode).toBe(0);
      expect(listing.stdout).toContain('"hidden": false');
      expect(listing.stdout).not.toContain("iconDataUri");
      expect(await harness.behavior.callRpc("list", {})).toMatchObject({
        cards: [
          { id: second.id, priority: 2, hidden: false },
          { id: first.id, hidden: true },
        ],
      });
      expect(
        await harness.behavior.runCli(["priority", first.id, "1"]),
      ).toMatchObject({ exitCode: 0 });
      expect(await harness.behavior.callRpc("list", {})).toMatchObject({
        cards: [
          { id: second.id, priority: 2, hidden: false },
          { id: first.id, priority: 1, hidden: false },
        ],
      });
      await expect(
        harness.behavior.callRpc("setHidden", {
          projectId: first.id,
          hidden: "true",
        }),
      ).rejects.toThrow();
      expect(
        await harness.behavior.runCli(["hide", first.id, "extra"]),
      ).toMatchObject({ exitCode: 1 });
      await expect(
        harness.behavior.callRpc("setPriority", {
          projectId: first.id,
          priority: 3,
        }),
      ).rejects.toThrow();
      expect(getProject(db, first.id)?.priority).toBe(1);
    } finally {
      await harness.lifecycle.dispose();
      db.$client.close();
    }
  });

  it("fetches a bounded recent list for only the requested project and includes archived titles", async () => {
    const { bb, harness } = createFakePluginHost({
      sdk: {
        threads: {
          list: async () => [
            makeThreadResponse({
              id: "thr_archived",
              title: null,
              titleFallback: "Archived work",
              archivedAt: 100,
              updatedAt: 200,
            }),
          ],
        },
      },
    });
    try {
      await plugin(bb);
      expect(
        await harness.behavior.callRpc("recentThreads", {
          projectId: "proj_test",
        }),
      ).toEqual({
        threads: [
          {
            id: "thr_archived",
            title: "Archived work",
            updatedAt: 200,
            archived: true,
          },
        ],
      });
      expect(harness.inspection.sdk.callsTo("threads.list")[0]).toEqual([
        { projectId: "proj_test", sort: "recent", limit: 5 },
      ]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("skips deleted legacy favorites but retains migration data on a transport failure", async () => {
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          get: async () => {
            throw Object.assign(new Error("Not found"), { status: 404 });
          },
        },
      },
    });
    try {
      await bb.storage.kv.set("starred-project-ids", ["deleted"]);
      await migrateFavorites(bb);
      expect(await bb.storage.kv.get("starred-project-ids")).toBeUndefined();
      harness.inspection.sdk.stub("projects.get", async () => {
        throw new Error("Offline");
      });
      await bb.storage.kv.set("starred-project-ids", ["retry"]);
      await expect(migrateFavorites(bb)).rejects.toThrow("Offline");
      expect(await bb.storage.kv.get("starred-project-ids")).toEqual(["retry"]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});

type TestDb = ReturnType<typeof createConnection>;

function placedProject(
  db: TestDb,
  projectId: string,
  hostId: string,
  path: string,
) {
  return {
    ...getProject(db, projectId)!,
    sources: [
      {
        id: `src_${projectId}`,
        projectId,
        type: "local_path" as const,
        hostId,
        path,
        isDefault: true,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  };
}

function cleanState(branch: string, ahead = 0) {
  return {
    branch,
    upstream: true,
    dirty: 0,
    insertions: 0,
    deletions: 0,
    ahead,
    behind: 0,
    remote: true,
    upstreamAt: 1_788_000_000_000,
    upstreamSubject: "Latest",
    git: "ok" as const,
  };
}

describe("project board machine work", () => {
  it("lists from the last known state without waiting for the machine, then inspects every project in one call", async () => {
    const db = createConnection(":memory:");
    migrate(db);
    const mac = upsertHost(db, noopNotifier, {
      name: "Mac",
      type: "persistent",
    });
    const alpha = createProject(db, noopNotifier, {
      name: "Alpha",
      source: { type: "local_path", hostId: mac.id, path: "/Users/me/alpha" },
    }).project;
    const beta = createProject(db, noopNotifier, {
      name: "Beta",
      source: { type: "local_path", hostId: mac.id, path: "/Users/me/beta" },
    }).project;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          list: async () => [
            placedProject(db, alpha.id, mac.id, "/Users/me/alpha"),
            placedProject(db, beta.id, mac.id, "/Users/me/beta"),
          ],
        },
        hosts: {
          list: async () => [makeHostResponse({ id: mac.id })],
        },
      },
      experimental_callHostRpc: async ({ method, input, hostId }) => {
        calls.push(`${hostId}:${method}:${JSON.stringify(input)}`);
        if (method === "inspectMany") {
          await gate;
          return {
            results: [
              { path: "/Users/me/alpha", state: cleanState("main", 2) },
              { path: "/Users/me/beta", state: cleanState("dev") },
            ],
          };
        }
        return {};
      },
    });
    try {
      await plugin(bb);
      const unknown = {
        locations: [{ git: "unknown", branch: null, offline: false }],
      };
      expect(await harness.behavior.callRpc("list", {})).toMatchObject({
        cards: [
          { id: alpha.id, ...unknown },
          { id: beta.id, ...unknown },
        ],
      });
      expect(calls).toEqual([]);
      const refreshing = harness.behavior.callRpc("refresh", { fetch: false });
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      expect(await harness.behavior.callRpc("list", {})).toMatchObject({
        cards: [unknown, unknown],
      });
      release();
      expect(await refreshing).toMatchObject({
        projects: [
          {
            id: alpha.id,
            locations: [{ branch: "main", ahead: 2, offline: false }],
          },
          { id: beta.id, locations: [{ branch: "dev", offline: false }] },
        ],
      });
      expect(calls).toEqual([
        `${mac.id}:inspectMany:{"repos":[{"path":"/Users/me/alpha","maxFetchAgeMs":300000},{"path":"/Users/me/beta","maxFetchAgeMs":300000}]}`,
      ]);
      const checkoutStates = [
        {
          hostId: mac.id,
          path: "/Users/me/alpha",
          ahead: 2,
          behind: 0,
          dirty: 0,
        },
        {
          hostId: mac.id,
          path: "/Users/me/beta",
          ahead: 0,
          behind: 0,
          dirty: 0,
        },
      ];
      expect(harness.internal_DO_NOT_USE_checkoutStates).toEqual(
        checkoutStates,
      );

      const reloaded = await harness.lifecycle.reload(plugin);
      expect(reloaded.harness.internal_DO_NOT_USE_checkoutStates).toEqual(
        checkoutStates,
      );
      calls.length = 0;
      expect(await reloaded.harness.behavior.callRpc("list", {})).toMatchObject(
        {
          cards: [
            {
              id: alpha.id,
              locations: [{ git: "ok", branch: "main", ahead: 2 }],
            },
            { id: beta.id, locations: [{ git: "ok", branch: "dev" }] },
          ],
        },
      );
      expect(calls).toEqual([]);
      await reloaded.harness.lifecycle.dispose();
    } finally {
      release();
      db.$client.close();
    }
  });

  it("keeps a failed project or machine on its last known state without affecting the others", async () => {
    const db = createConnection(":memory:");
    migrate(db);
    const mac = upsertHost(db, noopNotifier, {
      name: "Mac",
      type: "persistent",
    });
    const wsl = upsertHost(db, noopNotifier, {
      name: "WSL",
      type: "persistent",
    });
    const alpha = createProject(db, noopNotifier, {
      name: "Alpha",
      source: { type: "local_path", hostId: mac.id, path: "/a" },
    }).project;
    const broken = createProject(db, noopNotifier, {
      name: "Broken",
      source: { type: "local_path", hostId: mac.id, path: "/b" },
    }).project;
    const linux = createProject(db, noopNotifier, {
      name: "Linux",
      source: { type: "local_path", hostId: wsl.id, path: "/l" },
    }).project;
    let failing = false;
    const methods: string[] = [];
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          list: async () => [
            placedProject(db, alpha.id, mac.id, "/a"),
            placedProject(db, broken.id, mac.id, "/b"),
            placedProject(db, linux.id, wsl.id, "/l"),
          ],
        },
        hosts: {
          list: async () => [
            makeHostResponse({ id: mac.id }),
            makeHostResponse({ id: wsl.id }),
          ],
        },
      },
      experimental_callHostRpc: async ({ method, hostId }) => {
        methods.push(`${hostId}:${method}`);
        if (hostId === wsl.id) {
          if (failing) throw new Error("WSL timed out");
          return { results: [{ path: "/l", state: cleanState("linux") }] };
        }
        return {
          results: [
            { path: "/a", state: cleanState(failing ? "fresh" : "first") },
            failing
              ? { path: "/b", error: "index.lock exists" }
              : { path: "/b", state: cleanState("broken-branch") },
          ],
        };
      },
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await plugin(bb);
      await harness.behavior.callRpc("refresh", { fetch: false });
      failing = true;
      clock.mockReturnValue(now + 9_000);
      expect(await harness.behavior.callRpc("refresh", { fetch: false })).toMatchObject({
        projects: [
          {
            id: alpha.id,
            locations: [{ ...cleanState("fresh"), path: "/a", offline: false }],
          },
          {
            id: broken.id,
            locations: [
              { ...cleanState("broken-branch"), path: "/b", offline: true },
            ],
          },
          {
            id: linux.id,
            locations: [{ ...cleanState("linux"), path: "/l", offline: true }],
          },
        ],
      });
      expect(methods.sort()).toEqual(
        [
          `${mac.id}:inspectMany`,
          `${mac.id}:inspectMany`,
          `${wsl.id}:inspectMany`,
          `${wsl.id}:inspectMany`,
        ].sort(),
      );
    } finally {
      clock.mockRestore();
      await harness.lifecycle.dispose();
      db.$client.close();
    }
  });

  it("serves icons per project from the plugin database, including icons over the kv limit", async () => {
    const db = createConnection(":memory:");
    migrate(db);
    const mac = upsertHost(db, noopNotifier, {
      name: "Mac",
      type: "persistent",
    });
    const ghostty = createProject(db, noopNotifier, {
      name: "Ghostty",
      source: { type: "local_path", hostId: mac.id, path: "/g" },
    }).project;
    const old = createProject(db, noopNotifier, {
      name: "Old",
      source: { type: "local_path", hostId: mac.id, path: "/o" },
    }).project;
    const largeIcon = `data:image/png;base64,${"A".repeat(1_800_000)}`;
    let macStatus: "connected" | "disconnected" = "connected";
    const calls: string[] = [];
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          list: async () => [
            placedProject(db, ghostty.id, mac.id, "/g"),
            placedProject(db, old.id, mac.id, "/o"),
          ],
        },
        hosts: {
          list: async () => [
            makeHostResponse({ id: mac.id, status: macStatus }),
          ],
        },
      },
      experimental_callHostRpc: async ({ method, input }) => {
        calls.push(`${method}:${JSON.stringify(input)}`);
        return { dataUri: largeIcon };
      },
    });
    try {
      await bb.storage.kv.set(`project-icon:${mac.id}:/o`, {
        at: Date.now(),
        dataUri: "data:image/png;base64,T0xE",
      });
      await plugin(bb);
      expect(await bb.storage.kv.list("project-icon:")).toEqual([]);
      const listing = await harness.behavior.callRpc("list", {});
      expect(JSON.stringify(listing)).not.toContain("data:image");
      const iconsOf = async (projectIds: string[], from = harness) =>
        iconsSchema.parse(await from.behavior.callRpc("icons", { projectIds }))
          .icons;
      const [large, small] = await iconsOf([ghostty.id, old.id]);
      expect(small?.src).toBe("data:image/png;base64,T0xE");
      expect(large?.src).toMatch(
        /^\/api\/v1\/plugins\/[^/]+\/http\/icon\?projectId=/,
      );
      const query = large!.src!.slice(large!.src!.indexOf("/icon"));
      const served = await harness.behavior.fetchHttp("GET", query);
      expect(served.headers.get("content-type")).toBe("image/png");
      expect(served.headers.get("cache-control")).toContain("immutable");
      expect((await served.arrayBuffer()).byteLength).toBe(1_350_000);
      const outdated = await harness.behavior.fetchHttp(
        "GET",
        `${query}-outdated`,
      );
      expect(outdated.headers.get("cache-control")).toBe("no-store");
      expect(calls).toEqual(['icon:{"path":"/g"}']);

      macStatus = "disconnected";
      const reloaded = await harness.lifecycle.reload(plugin);
      expect(await iconsOf([ghostty.id], reloaded.harness)).toEqual([large]);
      expect(calls).toHaveLength(1);
      await reloaded.harness.lifecycle.dispose();
    } finally {
      db.$client.close();
    }
  });
});

const iconsSchema = z.object({
  icons: z.array(z.object({ src: z.string().nullable() }).passthrough()),
});

function spreadProject(
  db: TestDb,
  projectId: string,
  places: readonly { hostId: string; path: string }[],
) {
  return {
    ...getProject(db, projectId)!,
    sources: places.map((place, index) => ({
      id: `src_${projectId}_${index}`,
      projectId,
      type: "local_path" as const,
      hostId: place.hostId,
      path: place.path,
      isDefault: index === 0,
      createdAt: 0,
      updatedAt: 0,
    })),
  };
}

function machinePair(db: TestDb) {
  const mac = upsertHost(db, noopNotifier, {
    name: "Mac",
    type: "persistent",
  });
  const windows = upsertHost(db, noopNotifier, {
    name: "Windows",
    type: "persistent",
  });
  return {
    mac,
    windows,
    hosts: [
      makeHostResponse({ id: mac.id, name: "Mac" }),
      makeHostResponse({ id: windows.id, name: "Windows" }),
    ],
  };
}

describe("project board across machines", () => {
  it("brings every machine up to date in one sync, merges only when asked, and syncs pending visible projects from the CLI", async () => {
    const db = createConnection(":memory:");
    migrate(db);
    const { mac, windows, hosts } = machinePair(db);
    const make = (name: string) =>
      createProject(db, noopNotifier, {
        name,
        source: { type: "local_path", hostId: mac.id, path: `/x/${name}` },
      }).project;
    const app = make("App");
    const feature = make("Feature");
    const hidden = make("Hidden");
    const macApp = `${mac.id}:/Users/me/app`;
    const winApp = `${windows.id}:C:\\app`;
    const macFeature = `${mac.id}:/Users/me/feature`;
    const macHidden = `${mac.id}:/Users/me/hidden`;
    const states = new Map([
      [macApp, cleanState("main", 1)],
      [winApp, cleanState("main")],
      [macFeature, { ...cleanState("feature"), upstream: false }],
      [macHidden, cleanState("main", 3)],
    ]);
    const peers = new Map([
      [macApp, winApp],
      [winApp, macApp],
    ]);
    const calls: string[] = [];
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          list: async () => [
            spreadProject(db, app.id, [
              { hostId: mac.id, path: "/Users/me/app" },
              { hostId: windows.id, path: "C:\\app" },
            ]),
            spreadProject(db, feature.id, [
              { hostId: mac.id, path: "/Users/me/feature" },
            ]),
            spreadProject(db, hidden.id, [
              { hostId: mac.id, path: "/Users/me/hidden" },
            ]),
          ],
        },
        hosts: { list: async () => hosts },
      },
      experimental_callHostRpc: async ({ method, input, hostId }) => {
        const name = hostId === mac.id ? "mac" : "windows";
        if (method === "inspectMany") {
          const { repos } = input as {
            repos: { path: string; maxFetchAgeMs: number }[];
          };
          for (const repo of repos)
            calls.push(`${name}:inspect:${repo.path}:${repo.maxFetchAgeMs}`);
          return {
            results: repos.map(({ path }) => ({
              path,
              state: states.get(`${hostId}:${path}`)!,
            })),
          };
        }
        const { path, merge } = input as { path: string; merge?: boolean };
        const key = `${hostId}:${path}`;
        const state = states.get(key)!;
        calls.push(`${name}:${method}${merge ? ":merge" : ""}:${path}`);
        if (method === "push") {
          states.set(key, { ...state, ahead: 0, upstream: true });
          const peer = peers.get(key);
          if (peer) {
            const other = states.get(peer)!;
            states.set(peer, {
              ...other,
              behind: other.behind + Math.max(state.ahead, 1),
            });
          }
        }
        if (method === "pull")
          states.set(key, {
            ...state,
            behind: 0,
            ahead: merge ? state.ahead + 1 : state.ahead,
          });
        return {};
      },
    });
    try {
      updateProject(db, noopNotifier, hidden.id, { hidden: true });
      await plugin(bb);
      expect(
        await harness.behavior.callRpc("sync", {
          projectId: app.id,
          merge: false,
        }),
      ).toEqual({
        ok: true,
        steps: [
          { hostName: "Mac", action: "push", message: null },
          { hostName: "Windows", action: "pull", message: null },
        ],
        error: null,
      });
      expect(calls).toContain("windows:inspect:C:\\app:0");
      expect(states.get(winApp)).toMatchObject({ ahead: 0, behind: 0 });

      calls.length = 0;
      states.set(macApp, { ...cleanState("main", 1), behind: 2 });
      expect(
        await harness.behavior.callRpc("sync", {
          projectId: app.id,
          hostId: mac.id,
          merge: false,
        }),
      ).toMatchObject({ ok: false, steps: [], error: expect.stringMatching(/^Mac: .*merge/) });
      expect(calls.filter((call) => !call.includes(":inspect:"))).toEqual([]);
      expect(
        await harness.behavior.callRpc("sync", {
          projectId: app.id,
          hostId: mac.id,
          merge: true,
        }),
      ).toMatchObject({
        ok: true,
        steps: [{ action: "merge" }, { action: "push" }],
      });
      expect(calls.filter((call) => !call.includes(":inspect:"))).toEqual([
        "mac:pull:merge:/Users/me/app",
        "mac:push:/Users/me/app",
      ]);

      calls.length = 0;
      const synced = await harness.behavior.runCli(["sync-all", mac.id]);
      expect(synced.exitCode).toBe(0);
      expect(JSON.parse(synced.stdout ?? "")).toMatchObject({
        ok: true,
        results: [
          {
            name: "Feature",
            steps: [{ hostName: "Mac", action: "publish" }],
          },
        ],
      });
      expect(calls.filter((call) => !call.includes(":inspect:"))).toEqual([
        "mac:push:/Users/me/feature",
      ]);
      expect(await harness.behavior.runCli(["sync", app.id, "--merge"])).toMatchObject({
        exitCode: 0,
      });
      expect(
        await harness.behavior.runCli(["hide", app.id, "--merge"]),
      ).toMatchObject({ exitCode: 1 });
    } finally {
      await harness.lifecycle.dispose();
      db.$client.close();
    }
  });

  it("trashes folders only when every machine is backed up, never a folder holding another project, and keeps the project when trashing fails", async () => {
    const db = createConnection(":memory:");
    migrate(db);
    const { mac, windows, hosts } = machinePair(db);
    const make = (name: string) =>
      createProject(db, noopNotifier, {
        name,
        source: { type: "local_path", hostId: mac.id, path: `/x/${name}` },
      }).project;
    const app = make("App");
    const workspace = make("Workspace");
    const inner = make("Inner");
    const deleted = new Set<string>();
    const backups = new Map<string, object>();
    const backed = {
      exists: true,
      protectedPath: false,
      git: true,
      remote: true,
      dirty: 0,
      unpushed: 0,
      stashes: 0,
    };
    let trashFails = false;
    const trashed: string[] = [];
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          list: async () =>
            [
              spreadProject(db, app.id, [
                { hostId: mac.id, path: "/Users/me/app" },
                { hostId: windows.id, path: "C:\\Users\\me\\app" },
              ]),
              spreadProject(db, workspace.id, [
                { hostId: mac.id, path: "/Users/me/work" },
              ]),
              spreadProject(db, inner.id, [
                { hostId: mac.id, path: "/Users/me/Work/inner" },
              ]),
            ].filter((project) => !deleted.has(project.id)),
          delete: async ({ projectId }) => {
            deleted.add(projectId);
            return { ok: true };
          },
        },
        hosts: { list: async () => hosts },
      },
      experimental_callHostRpc: async ({ method, input, hostId }) => {
        const { path } = input as { path: string };
        if (method === "backupState") return backups.get(path) ?? backed;
        if (method === "trash") {
          if (trashFails && hostId === windows.id)
            throw new Error("Access is denied");
          trashed.push(path);
          return {};
        }
        return { results: [] };
      },
    });
    try {
      await plugin(bb);
      expect(
        await harness.behavior.callRpc("removalPlan", {
          projectId: workspace.id,
        }),
      ).toMatchObject({
        canTrash: false,
        locations: [{ status: "protected", detail: "Also holds Inner" }],
      });

      backups.set("/Users/me/app", { ...backed, unpushed: 2, stashes: 1 });
      expect(
        await harness.behavior.callRpc("remove", { projectId: app.id }),
      ).toEqual({ ok: false, error: "Mac: 2 unpushed commits, 1 stash" });
      expect(trashed).toEqual([]);

      backups.set("/Users/me/app", { ...backed, git: false, remote: false });
      trashFails = true;
      expect(
        await harness.behavior.callRpc("remove", { projectId: app.id }),
      ).toMatchObject({ ok: false });
      expect(deleted.has(app.id)).toBe(false);

      trashFails = false;
      backups.set("/Users/me/app", { ...backed, exists: false });
      expect(
        await harness.behavior.callRpc("removalPlan", { projectId: app.id }),
      ).toMatchObject({
        canTrash: true,
        locations: [{ status: "missing" }, { status: "backed-up" }],
      });
      trashed.length = 0;
      expect(
        await harness.behavior.runCli(["delete", app.id]),
      ).toMatchObject({ exitCode: 0 });
      expect(trashed).toEqual(["C:\\Users\\me\\app"]);
      expect(deleted.has(app.id)).toBe(true);
    } finally {
      await harness.lifecycle.dispose();
      db.$client.close();
    }
  });
});

describe("project board archiving", () => {
  it("archives every thread across pages and hides the project without deleting anything", async () => {
    const db = createConnection(":memory:");
    migrate(db);
    const host = upsertHost(db, noopNotifier, {
      name: "Mac",
      type: "persistent",
    });
    const app = createProject(db, noopNotifier, {
      name: "App",
      source: { type: "local_path", hostId: host.id, path: "/x/app" },
    }).project;
    const threads = new Map(
      Array.from({ length: 205 }, (_, index) => [
        `thr_${index}`,
        { archived: false, parent: index === 204 ? "thr_0" : null },
      ]),
    );
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: {
          get: async ({ projectId }) => ({
            ...getProject(db, app.id)!,
            id: projectId,
            kind: projectId === "proj_personal" ? "personal" : "standard",
          }),
          list: async () => [],
          update: async ({ projectId, hidden }) => ({
            ...updateProject(db, noopNotifier, projectId, { hidden })!,
            sources: [],
          }),
          delete: async () => {
            throw new Error("archive must not delete");
          },
        },
        threads: {
          list: async ({ limit }) =>
            [...threads]
              .filter(([, thread]) => !thread.archived)
              .slice(0, limit)
              .map(([id]) => makeThreadResponse({ id })),
          archive: async ({ threadId }) => {
            const tree = [...threads]
              .filter(([id, thread]) => id === threadId || thread.parent === threadId)
              .map(([id]) => id);
            for (const id of tree) threads.get(id)!.archived = true;
            return { ok: true, archivedThreadIds: tree };
          },
        },
      },
    });
    try {
      await plugin(bb);
      expect(
        await harness.behavior.runCli(["archive", app.id]),
      ).toMatchObject({ exitCode: 0 });
      expect([...threads.values()].every((thread) => thread.archived)).toBe(
        true,
      );
      expect(harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(
        204,
      );
      expect(harness.inspection.sdk.callsTo("threads.list")[0]).toEqual([
        {
          projectId: app.id,
          archived: false,
          includeHidden: true,
          limit: 200,
        },
      ]);
      expect(getProject(db, app.id)?.hidden).toBe(true);
      expect(
        await harness.behavior.callRpc("archive", { projectId: app.id }),
      ).toEqual({ archivedThreads: 0, hidden: true });
      await expect(
        harness.behavior.callRpc("archive", { projectId: "proj_personal" }),
      ).rejects.toThrow("Personal cannot be archived");
      expect(harness.inspection.sdk.callsTo("projects.delete")).toEqual([]);
    } finally {
      await harness.lifecycle.dispose();
      db.$client.close();
    }
  });
});
