import { afterEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

let host: FakePluginHost | null = null;

afterEach(async () => {
  await host?.harness.lifecycle.dispose();
  host = null;
});

describe("openThreadInFinder", () => {
  it("opens the thread environment and cleans up its short-lived command", async () => {
    host = createFakePluginHost({
      pluginId: "t3sidebar",
      sdk: {
        threads: {
          get: () =>
            makeThreadResponse({
              id: "thr_finder",
              environmentId: "env_1",
            }),
        },
        environments: {
          get: () => ({
            id: "env_1",
            path: "/workspace/project",
            status: "ready",
          }),
        },
        terminals: {
          create: () => ({
            id: "term_finder",
            status: "exited",
            exitCode: 0,
          }),
          close: () => ({ id: "term_finder" }),
        },
      },
    });
    await plugin(host.bb);

    await expect(
      host.harness.behavior.callRpc("openThreadInFinder", {
        threadId: "thr_finder",
      }),
    ).resolves.toEqual({ ok: true, error: null });
    expect(host.harness.inspection.sdk.callsTo("terminals.create")).toEqual([
      [
        {
          scope: { kind: "environment", environmentId: "env_1" },
          cols: 80,
          rows: 24,
          title: "Open in Finder",
          start: { mode: "command", command: "open ." },
        },
      ],
    ]);
    expect(host.harness.inspection.sdk.callsTo("terminals.close")).toEqual([
      [{ terminalId: "term_finder", mode: "force" }],
    ]);
  });

  it("does not create a command when the thread has no workspace", async () => {
    host = createFakePluginHost({
      pluginId: "t3sidebar",
      sdk: {
        threads: {
          get: () =>
            makeThreadResponse({
              id: "thr_personal",
              environmentId: null,
            }),
        },
      },
    });
    await plugin(host.bb);

    await expect(
      host.harness.behavior.callRpc("openThreadInFinder", {
        threadId: "thr_personal",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "This thread doesn't have a workspace.",
    });
    expect(host.harness.inspection.sdk.callsTo("terminals.create")).toEqual([]);
  });
});

describe("synced sidebar preferences", () => {
  it("merges changes from separate clients and retains thread expansion", async () => {
    host = createFakePluginHost({ pluginId: "t3sidebar" });
    await plugin(host.bb);
    await host.harness.behavior.callRpc("setPreference", {
      key: "sortOrder",
      value: "active",
    });
    await host.harness.behavior.callRpc("setPreference", {
      key: "showSettled",
      value: true,
    });
    await host.harness.behavior.callRpc("setPreference", {
      key: "threadExpanded",
      threadId: "thr_a",
      value: true,
    });
    await host.harness.behavior.callRpc("setPreference", {
      key: "threadExpanded",
      threadId: "thr_b",
      value: true,
    });
    await host.harness.behavior.callRpc("setPreference", {
      key: "threadExpanded",
      threadId: "thr_a",
      value: false,
    });
    await expect(
      host.harness.behavior.callRpc("getPreferences", {}),
    ).resolves.toEqual({
      revision: 5,
      activityFilter: "all",
      sortOrder: "active",
      showSettled: true,
      showSnoozed: false,
      expandedThreadIds: ["thr_b"],
      shelvedProjectIds: [],
    });
  });

  it("broadcasts the saved preferences and leaves the project scope to each device", async () => {
    host = createFakePluginHost({ pluginId: "t3sidebar" });
    await plugin(host.bb);
    const saved = await host.harness.behavior.callRpc("setPreference", {
      key: "showSnoozed",
      value: true,
    });
    expect(host.harness.inspection.realtimeSignals).toEqual([
      { channel: "sidebar-preferences", payload: { preferences: saved } },
    ]);
    await expect(
      host.harness.behavior.callRpc("setPreference", {
        key: "projectScope",
        value: "proj_1",
      }),
    ).rejects.toThrow();
  });

  it.each(["archive"])(
    "shows a sidebar saved on the retired %s sort as Last finished",
    async (sortOrder) => {
      host = createFakePluginHost({ pluginId: "t3sidebar" });
      await plugin(host.bb);
      host.bb.storage
        .database()
        .prepare(
          "INSERT INTO sidebar_preferences (id, value) VALUES ('current', ?)",
        )
        .run(
          JSON.stringify({
            revision: 3,
            activityFilter: "all",
            sortOrder,
            showSnoozed: false,
            showSettled: false,
            expandedThreadIds: ["thr_a"],
          }),
        );

      await expect(
        host.harness.behavior.callRpc("getPreferences", {}),
      ).resolves.toMatchObject({
        sortOrder: "active",
        expandedThreadIds: ["thr_a"],
      });
    },
  );

  it("reads and updates a stored row saved with retired keys and a retired filter, including the old shared project scope", async () => {
    host = createFakePluginHost({ pluginId: "t3sidebar" });
    await plugin(host.bb);
    host.bb.storage
      .database()
      .prepare(
        "INSERT INTO sidebar_preferences (id, value) VALUES ('current', ?)",
      )
      .run(
        JSON.stringify({
          revision: 3,
          projectScope: "proj_1",
          activityFilter: "working",
          sortOrder: "active",
          navExpand: "hover",
          navAlign: "start",
          showSnoozed: false,
          showSettled: true,
          expandedThreadIds: [],
        }),
      );

    await expect(
      host.harness.behavior.callRpc("setPreference", {
        key: "showSnoozed",
        value: true,
      }),
    ).resolves.toEqual({
      revision: 4,
      activityFilter: "all",
      sortOrder: "active",
      showSnoozed: true,
      showSettled: true,
      expandedThreadIds: [],
      shelvedProjectIds: [],
    });
  });

  it("moves through core validation, adopts the parent's section, and unpins", async () => {
    host = createFakePluginHost({
      pluginId: "t3sidebar",
      sdk: {
        threads: {
          get: () =>
            makeThreadResponse({ id: "thr_parent", sectionId: "section_a" }),
          update: () => makeThreadResponse({ id: "thr_child" }),
          unpin: () => makeThreadResponse({ id: "thr_child" }),
        },
      },
    });
    await plugin(host.bb);
    await host.harness.behavior.callRpc("moveThread", {
      threadId: "thr_child",
      parentThreadId: "thr_parent",
    });
    expect(host.harness.inspection.sdk.callsTo("threads.update")).toEqual([
      [
        {
          threadId: "thr_child",
          parentThreadId: "thr_parent",
          sectionId: "section_a",
        },
      ],
    ]);
    expect(host.harness.inspection.sdk.callsTo("threads.unpin")).toEqual([
      [{ threadId: "thr_child" }],
    ]);
  });

  it("keeps pin state when the core rejects an invalid move", async () => {
    host = createFakePluginHost({
      pluginId: "t3sidebar",
      sdk: {
        threads: {
          get: () => makeThreadResponse({ id: "thr_parent" }),
          update: () => {
            throw new Error("A thread cannot be its own ancestor");
          },
        },
      },
    });
    await plugin(host.bb);
    await expect(
      host.harness.behavior.callRpc("moveThread", {
        threadId: "thr_child",
        parentThreadId: "thr_parent",
      }),
    ).rejects.toThrow("ancestor");
    expect(host.harness.inspection.sdk.callsTo("threads.unpin")).toEqual([]);
  });
});

describe("getProjectIcon", () => {
  it("reads the project's icon from the host that owns its source", async () => {
    const faviconPath = "/Users/someone/shop/public/favicon.svg";
    host = createFakePluginHost({
      pluginId: "t3sidebar",
      sdk: {
        projects: {
          list: async () => [
            {
              id: "proj_shop",
              name: "Shop",
              sources: [
                {
                  hostId: "host_mac",
                  path: "/Users/someone/shop",
                  isDefault: true,
                },
              ],
            },
          ],
        },
        hosts: {
          pathsExist: async ({ paths }) => ({
            existence: Object.fromEntries(
              paths.map((p) => [
                p,
                faviconPath === p || faviconPath.startsWith(`${p}/`),
              ]),
            ),
          }),
        },
        files: {
          read: async ({ path }) => ({
            path,
            content: '<svg id="shop-icon"/>',
            contentEncoding: "utf8",
            sizeBytes: 21,
            sha256: "",
          }),
        },
      },
    });
    await plugin(host.bb);

    await expect(
      host.harness.behavior.callRpc("getProjectIcon", {
        projectId: "proj_shop",
      }),
    ).resolves.toMatchObject({
      kind: "favicon",
      svgData: '<svg id="shop-icon"/>',
    });
    await expect(
      host.harness.behavior.callRpc("getProjectIcons", {
        projectIds: ["proj_shop", "proj_unknown"],
      }),
    ).resolves.toMatchObject({
      icons: [
        {
          projectId: "proj_shop",
          src: expect.stringMatching(/^data:image\/svg/),
          unavailable: false,
        },
        { projectId: "proj_unknown", src: null, unavailable: false },
      ],
    });
    expect(host.harness.inspection.sdk.callsTo("files.read")).toEqual([
      [{ hostId: "host_mac", path: faviconPath }],
    ]);
  });
});

describe("frozen titles", () => {
  it("skips frozen threads when retitling and retitles them again once unfrozen", async () => {
    host = createFakePluginHost({
      pluginId: "t3sidebar",
      sdk: {
        threads: {
          retitle: ({ threadId }: { threadId: string }) => ({
            title: `New ${threadId}`,
          }),
        },
      },
    });
    await plugin(host.bb);
    await host.harness.behavior.callRpc("setTitleFrozen", {
      threadId: "thr_kept",
      frozen: true,
    });
    await expect(
      host.harness.behavior.callRpc("listFrozenTitles", {}),
    ).resolves.toEqual({ threadIds: ["thr_kept"] });

    await expect(
      host.harness.behavior.callRpc("retitleThreads", {
        threadIds: ["thr_kept", "thr_open"],
      }),
    ).resolves.toEqual({
      results: [{ threadId: "thr_open", title: "New thr_open", error: null }],
      skippedFrozen: ["thr_kept"],
    });
    expect(host.harness.inspection.sdk.callsTo("threads.retitle")).toEqual([
      [{ threadId: "thr_open" }],
    ]);

    await host.harness.behavior.callRpc("setTitleFrozen", {
      threadId: "thr_kept",
      frozen: false,
    });
    await expect(
      host.harness.behavior.callRpc("retitleThreads", {
        threadIds: ["thr_kept"],
      }),
    ).resolves.toEqual({
      results: [{ threadId: "thr_kept", title: "New thr_kept", error: null }],
      skippedFrozen: [],
    });
  });
});
