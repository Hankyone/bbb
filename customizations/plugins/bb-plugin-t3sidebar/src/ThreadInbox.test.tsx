import { z } from "zod";
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  loadPluginApp,
  renderSlot,
  type TestThreadActionsResolver,
} from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import {
  defaultSidebarPreferences,
  PREFERENCES_CHANNEL,
  applySidebarPreferenceChange,
  sidebarPreferenceChangeSchema,
  type SidebarPreferences,
} from "./preferences";
import { resetSidebarPreferencesForTests } from "./useSidebarPreferences";
import { resetProjectScopeForTests } from "./projectScope";
import { PROJECT_ICONS_CHANNEL } from "./projectIconChoice";
import { PROJECT_ICON_PERSIST_MS } from "./projectIconQueue";

const app = await loadPluginApp(() => import("../app"));
const inbox = app.threadLists[0]!;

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

const listProps = {
  activeThreadId: null,
  activeProjectId: null,
  Original: () => null,
  experimental_Original: () => null,
  isCompactViewport: false,
  onNavigate: () => {},
  experimental_scrollElement: document.createElement("div"),
};

function preferencesRpc(initial: Partial<SidebarPreferences> = {}) {
  let state: SidebarPreferences = {
    ...defaultSidebarPreferences,
    expandedThreadIds: [],
    ...initial,
  };
  return {
    getPreferences: () => state,
    setPreference: (input: unknown) => {
      state = applySidebarPreferenceChange(
        state,
        sidebarPreferenceChangeSchema.parse(input),
      );
      return state;
    },
  };
}

function recordLifecycleActions(ran: string[]): TestThreadActionsResolver {
  return (target) =>
    (["bb--core/archive", "bb--core/delete"] as const).map((key) => ({
      key,
      pluginId: "bb--core",
      group: "4_lifecycle",
      action: {
        label: key,
        icon: "Archive",
        run: async () => {
          ran.push(`${key} ${target.id}`);
        },
      },
    }));
}

function render(
  threads: PluginSidebarThread[],
  projects = [
    {
      id: "proj_1",
      name: "bb",
      isPersonal: false,
      href: "/projects/proj_1",
      settingsHref: "/projects/proj_1/settings",
    },
  ],
  threadActions?: TestThreadActionsResolver,
) {
  return renderSlot(inbox, listProps, {
    sidebarThreads: { status: "ready", threads, projects },
    ...(threadActions === undefined ? {} : { threadActions }),
    rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
  });
}

afterEach(() => {
  resetSidebarPreferencesForTests();
  resetProjectScopeForTests();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (!Element.prototype.scrollIntoView)
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: () => {},
      configurable: true,
    });
});

describe("t3sidebar registration", () => {
  it("registers exactly one thread list", () => {
    expect(app.threadLists).toHaveLength(1);
    expect(inbox.id).toBe("inbox");
  });
});

describe("ThreadInbox", () => {
  it("lists threads newest first", () => {
    render([
      thread({ id: "a", title: "Older", createdAt: 1 }),
      thread({ id: "b", title: "Newer", createdAt: 2 }),
    ]);
    const titles = screen
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(titles[0]).toContain("Newer");
    expect(titles[1]).toContain("Older");
  });

  it("sorts by when replies finished even when an older reply was just opened", async () => {
    render([
      thread({
        id: "a",
        title: "Finished earlier, just read",
        createdAt: 2,
        latestAttentionAt: 200,
        lastReadAt: 900,
        updatedAt: 900,
      }),
      thread({
        id: "b",
        title: "Finished later",
        createdAt: 1,
        latestAttentionAt: 300,
        updatedAt: 300,
      }),
    ]);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort: Newest" }),
      {
        button: 0,
        ctrlKey: false,
        pointerType: "mouse",
      },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Last finished/ }),
    );
    await waitFor(() => {
      const titles = screen
        .getAllByRole("listitem")
        .map((row) => row.textContent);
      expect(titles[0]).toContain("Finished later");
      expect(titles[1]).toContain("Finished earlier, just read");
    });
  });

  it("draws an inset hairline between cards and skips the last card in a group", () => {
    render([
      thread({ id: "a", title: "Older", createdAt: 1 }),
      thread({ id: "b", title: "Newer", createdAt: 2 }),
    ]);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const hairline = items[0]!.querySelector("[data-card-hairline]");
    expect(hairline).not.toBeNull();
    expect(hairline?.className).toContain("mx-2.5");
    expect(hairline?.className).toContain("bg-sidebar-border/40");
    expect(items[1]!.querySelector("[data-card-hairline]")).toBeNull();
  });

  it("marks every row as a host shortcut target", () => {
    render([thread({ id: "thr_x" })]);
    const row = screen.getByRole("link");
    expect(row.hasAttribute("data-sidebar-thread-shortcut-target")).toBe(true);
    expect(row.getAttribute("data-sidebar-thread-id")).toBe("thr_x");
  });

  it("opens a thread on click and closes the mobile drawer", () => {
    let navigated = 0;
    const rendered = renderSlot(
      inbox,
      { ...listProps, onNavigate: () => (navigated += 1) },
      {
        sidebarThreads: {
          status: "ready",
          threads: [thread({ id: "thr_open" })],
          projects: [
            {
              id: "proj_1",
              name: "bb",
              isPersonal: false,
              href: "/projects/proj_1",
              settingsHref: "/projects/proj_1/settings",
            },
          ],
        },
        rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
      },
    );
    fireEvent.click(screen.getByRole("link"));
    expect(rendered.inspection.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_open",
      options: { split: false },
    });
    expect(navigated).toBe(1);
  });

  it("opens in a split with the platform modifier held", () => {
    const rendered = render([thread({ id: "thr_split" })]);
    fireEvent.click(screen.getByRole("link"), { metaKey: true });
    expect(rendered.inspection.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_split",
      options: { split: true },
    });
  });

  it("separates pinned threads from the inbox", () => {
    render([
      thread({ id: "a", title: "Plain" }),
      thread({ id: "b", title: "Stuck", isPinned: true }),
    ]);
    const pinned = screen.getByRole("region", { name: /pinned/i });
    expect(within(pinned).getByText("Stuck")).toBeDefined();
  });

  it("ships no search field of its own", () => {
    render([thread({ id: "a" })]);
    expect(screen.queryByLabelText("Search threads")).toBeNull();
  });

  it("ships no new-thread button of its own", () => {
    render([thread({ id: "a" })]);
    expect(screen.queryByLabelText("New thread")).toBeNull();
  });

  it("keeps inactive cards readable at rest and on teal hover", () => {
    render([thread({ id: "a", title: "Quiet thread" })]);
    const rowSurface = screen.getByRole("listitem").firstElementChild;

    expect(rowSurface?.className).toContain("hover:bg-sidebar-accent");
    expect(rowSurface?.className).not.toContain("hover:bg-sidebar-accent/60");
    expect(screen.getByText("Quiet thread").className).toContain(
      "text-sidebar-foreground",
    );
    expect(screen.getByText("Quiet thread").className).toContain(
      "group-hover/card:text-sidebar-accent-foreground",
    );
  });

  it("renders fallback project initials on a paired sidebar surface", async () => {
    render([thread({ id: "a" })]);
    const initial = await waitFor(() => screen.getAllByText("B")[0]!);

    expect(initial.className).toContain("bg-sidebar");
    expect(initial.className).toContain("text-sidebar-foreground");
  });

  it("marks loaded project images for adaptive contrast", async () => {
    const dataUri =
      "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";
    renderSlot(
      inbox,
      { ...listProps, activeThreadId: "adaptive-icon" },
      {
        sidebarThreads: {
          status: "ready",
          threads: [
            thread({ id: "adaptive-icon", projectId: "proj_adaptive" }),
          ],
          projects: [
            {
              id: "proj_adaptive",
              name: "Adaptive",
              isPersonal: false,
              href: "/projects/proj_adaptive",
              settingsHref: "/projects/proj_adaptive/settings",
            },
          ],
        },
        rpc: {
          ...preferencesRpc(),
          listLifecycle: () => ({ rows: [] }),
          getProjectIcons: () => ({
            icons: [
              { projectId: "proj_adaptive", src: dataUri, unavailable: false },
            ],
          }),
        },
      },
    );

    await waitFor(() => {
      const icons = screen.getAllByAltText("Adaptive");
      expect(icons).toHaveLength(2);
      for (const icon of icons) {
        expect(icon.getAttribute("data-t3-project-icon")).toBe("");
        expect(icon.getAttribute("data-t3-project-id")).toBe("proj_adaptive");
      }
    });
  });

  it("keeps project icons and letters on screen while the connection drops and returns", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const waiting: Array<{
      answer: (src: string | null) => void;
      fail: () => void;
    }> = [];
    const slot = renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [thread({ id: "kept-icon", projectId: "proj_kept" })],
        projects: [
          {
            id: "proj_kept",
            name: "Kept",
            isPersonal: false,
            href: "/projects/proj_kept",
            settingsHref: "/projects/proj_kept/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({ rows: [] }),
        getProjectIcons: () =>
          new Promise((resolve, reject) => {
            waiting.push({
              answer: (src) =>
                resolve({
                  icons: [{ projectId: "proj_kept", src, unavailable: false }],
                }),
              fail: () => reject(new Error("connection lost")),
            });
          }),
      },
    });
    const shown = () =>
      screen.queryAllByAltText("Kept").map((icon) => icon.getAttribute("src"));
    const nextRequest = async (count: number) => {
      await waitFor(() => expect(waiting).toHaveLength(count));
      return waiting[count - 1]!;
    };
    const settle = () =>
      act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    const old = "data:image/png;base64,old";
    const fresh = "data:image/png;base64,fresh";

    try {
      (await nextRequest(1)).answer(old);
      await waitFor(() => expect(shown()).toEqual([old, old]));

      vi.setSystemTime(Date.now() + 2 * PROJECT_ICON_PERSIST_MS);
      await slot.setRealtimeConnectionState("reconnecting");
      expect(shown()).toEqual([old, old]);
      (await nextRequest(2)).fail();
      await settle();
      expect(shown()).toEqual([old, old]);

      await slot.setRealtimeConnectionState("connected");
      expect(shown()).toEqual([old, old]);
      (await nextRequest(3)).answer(fresh);
      await waitFor(() => expect(shown()).toEqual([fresh, fresh]));

      await slot.emitRealtime(PROJECT_ICONS_CHANNEL, null);
      expect(shown()).toEqual([fresh, fresh]);
      (await nextRequest(4)).answer(null);
      await waitFor(() => expect(screen.queryAllByText("K")).toHaveLength(2));
      expect(shown()).toEqual([]);

      vi.setSystemTime(Date.now() + 2 * PROJECT_ICON_PERSIST_MS);
      await slot.setRealtimeConnectionState("reconnecting");
      expect(screen.queryAllByText("K")).toHaveLength(2);
      (await nextRequest(5)).fail();
      await settle();
      expect(screen.queryAllByText("K")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the teal foreground throughout an expanded active card", async () => {
    renderSlot(
      inbox,
      { ...listProps, activeThreadId: "parent" },
      {
        sidebarThreads: {
          status: "ready",
          threads: [
            thread({ id: "parent", title: "Parent thread" }),
            thread({
              id: "child",
              title: "Child thread",
              parentThreadId: "parent",
            }),
          ],
          projects: [
            {
              id: "proj_1",
              name: "bb",
              isPersonal: false,
              href: "/projects/proj_1",
              settingsHref: "/projects/proj_1/settings",
            },
          ],
        },
        rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
      },
    );

    expect(screen.getByText("Parent thread").className).toContain(
      "text-sidebar-accent-foreground",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Child threads: 1 done" }),
    );
    const child = (await screen.findByText("Child thread")).closest("button")!;
    expect(child.className).toContain("text-sidebar-accent-foreground");
    expect(within(child).getByText("Finished").className).toContain(
      "text-sidebar-accent-foreground",
    );
  });

  it("does not save the expansion again when the open child's card is already expanded", async () => {
    const preferences = preferencesRpc({ expandedThreadIds: ["parent"] });
    const setPreference = vi.fn(preferences.setPreference);
    const threads = [
      thread({ id: "parent", title: "Parent thread" }),
      thread({ id: "child", title: "Child thread", parentThreadId: "parent" }),
    ];
    const slot = renderSlot(
      inbox,
      { ...listProps, activeThreadId: "parent" },
      {
        sidebarThreads: {
          status: "ready",
          threads,
          projects: [],
        },
        rpc: {
          ...preferences,
          setPreference,
          listLifecycle: () => ({ rows: [] }),
        },
      },
    );
    await screen.findByText("Child thread");
    slot.rerender(<inbox.component {...listProps} activeThreadId="child" />);
    await waitFor(() =>
      expect(
        screen.getByText("Child thread").closest("[data-t3-child-row]")
          ?.className,
      ).toContain("bg-sidebar-accent"),
    );
    expect(setPreference).not.toHaveBeenCalled();
  });

  it("paints a selected child with the teal selected surface, not the page canvas", async () => {
    renderSlot(
      inbox,
      { ...listProps, activeThreadId: "child" },
      {
        sidebarThreads: {
          status: "ready",
          threads: [
            thread({ id: "parent", title: "Parent thread" }),
            thread({
              id: "child",
              title: "Child thread",
              parentThreadId: "parent",
            }),
          ],
          projects: [
            {
              id: "proj_1",
              name: "bb",
              isPersonal: false,
              href: "/projects/proj_1",
              settingsHref: "/projects/proj_1/settings",
            },
          ],
        },
        rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
      },
    );

    const childTitle = await screen.findByText("Child thread");
    const childRow = childTitle.closest("button");
    expect(childRow).not.toBeNull();
    expect(childRow?.className).toContain("bg-sidebar-accent");
    expect(childRow?.className).toContain("text-sidebar-accent-foreground");
    expect(childRow?.className.split(/\s+/)).not.toContain("bg-background");
    expect(childRow?.className.split(/\s+/)).not.toContain("text-foreground");
    expect(childTitle.className).toContain("text-sidebar-accent-foreground");
    expect(within(childRow!).getByText("Finished").className).toContain(
      "text-sidebar-accent-foreground",
    );

    const parentCard = screen.getByRole("listitem").firstElementChild;
    expect(parentCard?.className).not.toContain("bg-sidebar-accent");
    expect(parentCard?.className).not.toContain("group/card");
  });

  it("scopes to one project and clears the scope when clicked again", async () => {
    render(
      [
        thread({ id: "a", title: "In bb", projectId: "proj_1" }),
        thread({ id: "b", title: "In other", projectId: "proj_2" }),
      ],
      [
        {
          id: "proj_1",
          name: "bb",
          isPersonal: false,
          href: "/projects/proj_1",
          settingsHref: "/projects/proj_1/settings",
        },
        {
          id: "proj_2",
          name: "other",
          isPersonal: false,
          href: "/projects/proj_2",
          settingsHref: "/projects/proj_2/settings",
        },
      ],
    );
    const project = screen.getByRole("button", { name: /^other:/ });
    fireEvent.click(project);
    await waitFor(() =>
      expect(screen.getAllByRole("listitem")).toHaveLength(1),
    );
    expect(screen.getByText("In other")).toBeDefined();
    expect(project.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(project);
    await waitFor(() =>
      expect(screen.getAllByRole("listitem")).toHaveLength(2),
    );
    expect(project.getAttribute("aria-pressed")).toBe("false");
  });

  const twoProjects = [
    {
      id: "proj_1",
      name: "bb",
      isPersonal: false,
      href: "/projects/proj_1",
      settingsHref: "/projects/proj_1/settings",
    },
    {
      id: "proj_2",
      name: "other",
      isPersonal: false,
      href: "/projects/proj_2",
      settingsHref: "/projects/proj_2/settings",
    },
  ];
  const twoProjectThreads = () => [
    thread({ id: "a", title: "In bb", projectId: "proj_1" }),
    thread({ id: "b", title: "In other", projectId: "proj_2" }),
  ];

  it("keeps the project scope on this device without saving it to the server", async () => {
    const saved: unknown[] = [];
    const options = {
      sidebarThreads: {
        status: "ready" as const,
        threads: twoProjectThreads(),
        projects: twoProjects,
      },
      rpc: {
        getPreferences: () => defaultSidebarPreferences,
        setPreference: (input: unknown) => {
          saved.push(input);
          return defaultSidebarPreferences;
        },
        listLifecycle: () => ({ rows: [] }),
      },
    };
    const first = renderSlot(inbox, listProps, options);
    fireEvent.click(await screen.findByRole("button", { name: /^other:/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    first.unmount();

    renderSlot(inbox, listProps, options);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("In other")).toBeDefined();
    expect(saved).toEqual([]);
  });

  it("applies a synced filter before the server confirms the change", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: twoProjectThreads(),
        projects: twoProjects,
      },
      rpc: {
        getPreferences: () => defaultSidebarPreferences,
        setPreference: () => new Promise<SidebarPreferences>(() => {}),
        listLifecycle: () => ({ rows: [] }),
      },
    });
    const alwaysOn = await screen.findByRole("button", { name: /^Always on:/ });
    fireEvent.click(alwaysOn);
    expect(alwaysOn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("No Always on threads")).toBeDefined();
  });

  it("restores the saved filter when the change cannot be saved", async () => {
    const toast = await import("sonner");
    vi.spyOn(toast.toast, "error").mockImplementation(() => "");
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: twoProjectThreads(),
        projects: twoProjects,
      },
      rpc: {
        getPreferences: () => defaultSidebarPreferences,
        setPreference: () => Promise.reject(new Error("offline")),
        listLifecycle: () => ({ rows: [] }),
      },
    });
    const alwaysOn = await screen.findByRole("button", { name: /^Always on:/ });
    fireEvent.click(alwaysOn);
    expect(alwaysOn.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() =>
      expect(screen.getAllByRole("listitem")).toHaveLength(2),
    );
    expect(alwaysOn.getAttribute("aria-pressed")).toBe("false");
  });

  it("shows only threads with an Always on listener, following the project scope", async () => {
    const listed: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      listed.push([url, init?.method]);
      return new Response(
        JSON.stringify({
          ok: true,
          result: [
            { threadId: "watch", state: "running" },
            { threadId: "paused", state: "paused" },
            { threadId: "elsewhere", state: "running" },
            { threadId: "thr_gone", state: "waiting" },
          ],
        }),
      );
    });
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({ id: "watch", title: "Vars watcher" }),
          thread({ id: "paused", title: "Paused watcher" }),
          thread({ id: "plain", title: "Plain thread" }),
          thread({
            id: "elsewhere",
            title: "Other watcher",
            projectId: "proj_2",
          }),
        ],
        projects: twoProjects,
      },
      rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
    });
    const alwaysOn = await screen.findByRole("button", {
      name: "Always on: 3 threads",
    });
    expect(listed).toEqual([
      ["/api/v1/plugins/always-on/rpc/listStates", "POST"],
    ]);
    fireEvent.click(alwaysOn);
    const titles = () =>
      screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
    expect(titles()).toHaveLength(3);
    expect(titles().some((title) => title.includes("Plain thread"))).toBe(
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: /^bb:/ }));
    expect(
      screen.getByRole("button", { name: "Always on: 2 threads" }),
    ).toBeDefined();
    expect(titles()).toHaveLength(2);
    expect(titles().some((title) => title.includes("Other watcher"))).toBe(
      false,
    );
  });

  it("applies another client's filter from the broadcast without refetching", async () => {
    let reads = 0;
    const slot = renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: twoProjectThreads(),
        projects: twoProjects,
      },
      rpc: {
        getPreferences: () => {
          reads += 1;
          return defaultSidebarPreferences;
        },
        listLifecycle: () => ({ rows: [] }),
      },
    });
    await waitFor(() => expect(reads).toBe(1));
    await slot.emitRealtime(PREFERENCES_CHANNEL, {
      preferences: {
        ...defaultSidebarPreferences,
        revision: 7,
        activityFilter: "always-on",
      },
    });
    await waitFor(() =>
      expect(screen.getByText("No Always on threads")).toBeDefined(),
    );
    expect(reads).toBe(1);
  });

  it("automatically shows only projects with active threads in host order", () => {
    render(
      [
        thread({ id: "a", title: "In other", projectId: "proj_2" }),
        thread({ id: "b", title: "Also other", projectId: "proj_2" }),
        thread({ id: "c", title: "Busy", projectId: "proj_busy" }),
      ],
      [
        {
          id: "proj_idle",
          name: "idle",
          isPersonal: false,
          href: "/projects/proj_idle",
          settingsHref: "/projects/proj_idle/settings",
        },
        {
          id: "proj_busy",
          name: "busy",
          isPersonal: false,
          href: "/projects/proj_busy",
          settingsHref: "/projects/proj_busy/settings",
        },
        {
          id: "proj_2",
          name: "other",
          isPersonal: false,
          href: "/projects/proj_2",
          settingsHref: "/projects/proj_2/settings",
        },
      ],
    );
    const buttons = within(
      screen.getByRole("group", { name: "Filter by project" }),
    ).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      expect.stringContaining("busy: 1 thread"),
      expect.stringContaining("other: 2 threads"),
    ]);
  });

  it("collapses put-away projects into an Others menu and keeps their quiet threads out of the list", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({ id: "a", title: "In bb", projectId: "proj_1" }),
          thread({ id: "b", title: "Snoozed work", projectId: "proj_2" }),
          thread({
            id: "c",
            title: "Needs me",
            projectId: "proj_2",
            hasPendingInteraction: true,
          }),
        ],
        projects: twoProjects,
      },
      rpc: {
        ...preferencesRpc({ shelvedProjectIds: ["proj_2"] }),
        listLifecycle: () => ({ rows: [] }),
      },
    });
    const grid = screen.getByRole("group", { name: "Filter by project" });
    await waitFor(() =>
      expect(
        within(grid).queryByRole("button", { name: /^other:/ }),
      ).toBeNull(),
    );
    expect(screen.queryByText("Snoozed work")).toBeNull();
    expect(screen.getByText("Needs me")).toBeDefined();
    const others = within(grid).getByRole("button", { name: /^Others/ });
    fireEvent.pointerDown(others, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: /^other/ }));
    await waitFor(() => expect(screen.getByText("Snoozed work")).toBeDefined());
    expect(
      within(grid)
        .getByRole("button", { name: /^Others/ })
        .getAttribute("aria-label"),
    ).toContain("showing other");
  });

  it("opens the Others menu as a phone drawer and brings a project back from it", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
    const changes: unknown[] = [];
    const preferences = preferencesRpc({ shelvedProjectIds: ["proj_2"] });
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({ id: "a", title: "In bb", projectId: "proj_1" }),
          thread({ id: "b", title: "Snoozed work", projectId: "proj_2" }),
        ],
        projects: twoProjects,
      },
      rpc: {
        getPreferences: preferences.getPreferences,
        setPreference: (input: unknown) => {
          changes.push(input);
          return preferences.setPreference(input);
        },
        listLifecycle: () => ({ rows: [] }),
      },
    });
    const grid = screen.getByRole("group", { name: "Filter by project" });
    fireEvent.click(
      await within(grid).findByRole("button", { name: /^Others/ }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Bring back" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "other" }));
    await waitFor(() =>
      expect(changes).toContainEqual({
        key: "projectShelved",
        projectId: "proj_2",
        value: false,
      }),
    );
  });

  it("switches to archived threads, newest first, and unarchives one", async () => {
    const unsettled: string[] = [];
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({ id: "live", title: "Still active", projectId: "proj_1" }),
          thread({
            id: "old",
            title: "Archived long ago",
            projectId: "proj_1",
            isArchived: true,
            archivedAt: 10,
          }),
          thread({
            id: "recent",
            title: "Archived yesterday",
            projectId: "proj_1",
            isArchived: true,
            archivedAt: 20,
          }),
        ],
        projects: twoProjects,
        experimental_archived: {
          status: "ready",
          hasNextPage: false,
          isFetchingNextPage: false,
          isFetchNextPageError: false,
          fetchNextPage: async () => {},
        },
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({ rows: [] }),
        unsettle: (input: unknown) => {
          unsettled.push(
            z.object({ threadId: z.string() }).parse(input).threadId,
          );
          return { ok: true };
        },
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
    const archive = await screen.findByRole("region", { name: "Archived" });
    expect(screen.queryByText("Still active")).toBeNull();
    expect(
      within(archive)
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual(["Archived yesterday", "Archived long ago"]);
    fireEvent.click(
      within(archive).getAllByRole("button", { name: "Unarchive thread" })[0]!,
    );
    await waitFor(() => expect(unsettled).toEqual(["recent"]));
  });

  it("shows group chips only for Personal and narrows the list to a group", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({
            id: "a",
            title: "Desk research",
            projectId: "proj_personal",
            sectionId: "sec_r",
          }),
          thread({
            id: "b",
            title: "Car service",
            projectId: "proj_personal",
            sectionId: null,
          }),
          thread({
            id: "c",
            title: "In bb",
            projectId: "proj_1",
            sectionId: "sec_r",
          }),
        ],
        projects: [
          ...twoProjects,
          {
            id: "proj_personal",
            name: "Personal",
            isPersonal: true,
            href: "/",
            settingsHref: "/settings/projects/proj_personal",
          },
        ],
        sections: [
          { id: "sec_r", name: "Research", createdAt: 1, updatedAt: 1 },
        ],
      },
      rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
    });
    expect(screen.queryByRole("group", { name: "Filter by group" })).toBeNull();
    const groupTag = (title: string) =>
      screen.getByText(title).closest("li")?.querySelector(".t3-group-tag")
        ?.textContent;
    expect(groupTag("Desk research")).toBe("Research");
    expect(groupTag("Car service")).toBeUndefined();
    expect(groupTag("In bb")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: /^bb:/ }));
    expect(screen.queryByRole("group", { name: "Filter by group" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Personal:/ }));
    const chips = await screen.findByRole("group", { name: "Filter by group" });
    expect(
      within(chips)
        .getAllByRole("button")
        .map((chip) => chip.textContent),
    ).toEqual(["All 2", "Research 1", "* 1"]);
    expect(
      within(chips).getByRole("button", { name: "Ungrouped 1" }),
    ).toBeDefined();
    fireEvent.click(within(chips).getByRole("button", { name: /^Research/ }));
    await waitFor(() => expect(screen.queryByText("Car service")).toBeNull());
    expect(screen.getByText("Desk research")).toBeDefined();
    expect(screen.queryByText("In bb")).toBeNull();
  });

  it("does not show a project button for only settled threads", () => {
    render(
      [
        thread({ id: "a", title: "Live", projectId: "proj_live" }),
        thread({
          id: "b",
          title: "Old",
          projectId: "proj_old",
          isArchived: true,
        }),
      ],
      [
        {
          id: "proj_old",
          name: "old",
          isPersonal: false,
          href: "/projects/proj_old",
          settingsHref: "/projects/proj_old/settings",
        },
        {
          id: "proj_live",
          name: "live",
          isPersonal: false,
          href: "/projects/proj_live",
          settingsHref: "/projects/proj_live/settings",
        },
      ],
    );
    const buttons = within(
      screen.getByRole("group", { name: "Filter by project" }),
    ).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.getAttribute("aria-label")).toContain("live: 1 thread");
  });

  it("puts archived threads on the Settled shelf", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({
            id: "thr_old",
            title: "Archived work",
            isArchived: true,
          }),
        ],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
    });
    const shelf = await screen.findByRole("region", { name: "Settled" });
    expect(within(shelf).getByText(/Settled \(1\)/)).toBeDefined();
  });

  it("reports an empty inbox and a fruitless search differently", () => {
    render([]);
    expect(screen.getByText("No threads yet")).toBeDefined();
  });
});

describe("parking threads", () => {
  it("moves a settled thread to the Settled shelf", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({
            id: "thr_done",
            title: "Finished work",
            isArchived: true,
          }),
        ],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
    });
    const shelf = await screen.findByRole("region", { name: "Settled" });
    expect(within(shelf).getByText(/Settled \(1\)/)).toBeDefined();
    expect(screen.queryByText("Finished work")).toBeNull();
    fireEvent.click(within(shelf).getByRole("button"));
    expect(await within(shelf).findByText("Finished work")).toBeDefined();
  });

  it("puts recently archived threads on the Settled shelf", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({
          rows: [
            {
              threadId: "thr_old",
              settledAt: 200,
              snoozedUntil: null,
              snoozedAt: null,
            },
          ],
          settledThreads: [
            {
              id: "thr_old",
              projectId: "proj_1",
              title: "Archived work",
              titleFallback: null,
              parentThreadId: null,
              providerId: "codex",
              createdAt: 100,
              updatedAt: 150,
              latestAttentionAt: 150,
            },
          ],
        }),
      },
    });
    const shelf = await screen.findByRole("region", { name: "Settled" });
    expect(within(shelf).getByText(/Settled \(1\)/)).toBeDefined();
    fireEvent.click(within(shelf).getByRole("button"));
    expect(await within(shelf).findByText("Archived work")).toBeDefined();
  });

  it("returns a thread to the inbox when the other sidebar unarchives it", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [thread({ id: "thr_old", title: "Back in play" })],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({
          rows: [
            {
              threadId: "thr_old",
              settledAt: 200,
              snoozedUntil: null,
              snoozedAt: null,
            },
          ],
          settledThreads: [
            {
              id: "thr_old",
              projectId: "proj_1",
              title: "Back in play",
              titleFallback: null,
              parentThreadId: null,
              providerId: "codex",
              createdAt: 100,
              updatedAt: 150,
              latestAttentionAt: 150,
            },
          ],
        }),
      },
    });
    expect(await screen.findByText("Back in play")).toBeDefined();
    expect(screen.queryByRole("region", { name: "Settled" })).toBeNull();
  });

  it("keeps a working thread out of the shelves and offers no park action", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({
            id: "thr_busy",
            title: "Still running",
            indicator: "runtime",
            activity: {
              workflows: 0,
              backgroundAgents: 0,
              backgroundCommands: 0,
              planMode: 0,
            },
          }),
        ],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({
          rows: [
            {
              threadId: "thr_busy",
              settledAt: 200,
              snoozedUntil: null,
              snoozedAt: null,
            },
          ],
        }),
      },
    });
    expect(await screen.findByText("Still running")).toBeDefined();
    expect(screen.queryByRole("region", { name: "Settled" })).toBeNull();
    expect(screen.queryByLabelText("Settle thread")).toBeNull();
  });

  it("offers settle and snooze on a parkable thread", async () => {
    render([thread({ id: "thr_park", title: "Quiet" })]);
    const settle = await screen.findByLabelText("Settle thread");
    const snooze = screen.getByLabelText("Snooze until tomorrow");
    expect(settle.className).toContain("text-sidebar-accent-foreground");
    expect(snooze.className).toContain("text-sidebar-accent-foreground");
  });

  it("settles a thread when the user clicks Settle", async () => {
    let settled: string | null = null;
    const ran: string[] = [];
    renderSlot(inbox, listProps, {
      threadActions: recordLifecycleActions(ran),
      sidebarThreads: {
        status: "ready",
        threads: [thread({ id: "thr_park", title: "Quiet" })],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({ rows: [] }),
        settle: (input) => {
          settled = (input as { threadId: string }).threadId;
          return { ok: true };
        },
      },
    });
    fireEvent.click(await screen.findByLabelText("Settle thread"));
    await waitFor(() => expect(settled).toBe("thr_park"));
    expect(ran).toEqual(["bb--core/archive thr_park"]);
  });

  it("shows the wake countdown on a snoozed row", async () => {
    const wakeAt = Date.now() + 2 * 60 * 60 * 1000;
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [thread({ id: "thr_snz", title: "Later" })],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({
          rows: [
            {
              threadId: "thr_snz",
              settledAt: null,
              snoozedUntil: wakeAt,
              snoozedAt: Date.now(),
            },
          ],
        }),
      },
    });
    const shelf = await screen.findByRole("region", { name: "Snoozed" });
    fireEvent.click(within(shelf).getByRole("button"));
    expect(await within(shelf).findByText("2h")).toBeDefined();
    expect(within(shelf).getByLabelText("Wake thread now")).toBeDefined();
  });
});

describe("row context menu", () => {
  it("offers the plugin's own thread actions on right-click", async () => {
    render([thread({ id: "thr_menu", title: "Right click me" })]);
    const row = await screen.findByText("Right click me");
    fireEvent.contextMenu(row);
    const menu = await screen.findByRole("menu", { name: "Thread actions" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent || item.getAttribute("aria-label")),
    ).toEqual([
      "Open in split",
      "Open in Finder",
      "Copy thread reference",
      "New parent thread",
      "Move thread…",
      "Retitle",
      "Freeze title",
      "Mark unread",
      "Pin",
      "Archive",
      "Delete",
    ]);
    expect(menu.querySelectorAll("svg[data-icon]")).toHaveLength(11);
    const copyItem = within(menu).getByText("Copy thread reference");
    expect(copyItem.className).toContain("hover:bg-state-hover");
    expect(copyItem.className).toContain("data-[highlighted]:bg-state-hover");
  });

  it("opens the thread workspace through the plugin backend", async () => {
    const openThreadInFinder = vi.fn(() => ({ ok: true, error: null }));
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [thread({ id: "thr_finder", title: "Show workspace" })],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({ rows: [] }),
        openThreadInFinder,
      },
    });
    fireEvent.contextMenu(await screen.findByText("Show workspace"));
    const menu = await screen.findByRole("menu", { name: "Thread actions" });
    fireEvent.click(within(menu).getByText("Open in Finder"));
    await waitFor(() =>
      expect(openThreadInFinder).toHaveBeenCalledWith({
        threadId: "thr_finder",
      }),
    );
  });

  it("retitles one thread from the menu and every visible thread from the filter bar", async () => {
    const retitleThreads = vi.fn((input: unknown) => {
      const { threadIds } = input as { threadIds: string[] };
      return {
        results: threadIds.map((threadId) => ({
          threadId,
          title: "🧭 Renamed",
          error: null,
        })),
      };
    });
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({ id: "thr_one", title: "First" }),
          thread({ id: "thr_two", title: "Second", projectId: "proj_2" }),
        ],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
          {
            id: "proj_2",
            name: "web",
            isPersonal: false,
            href: "/projects/proj_2",
            settingsHref: "/projects/proj_2/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({ rows: [] }),
        retitleThreads,
      },
    });
    fireEvent.contextMenu(await screen.findByText("First"));
    const menu = await screen.findByRole("menu", { name: "Thread actions" });
    fireEvent.click(within(menu).getByText("Retitle"));
    await waitFor(() =>
      expect(retitleThreads).toHaveBeenCalledWith({ threadIds: ["thr_one"] }),
    );

    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Retitle 2 visible threads",
    });
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(retitleThreads).toHaveBeenCalledTimes(2));
    expect(
      (
        retitleThreads.mock.calls[1]?.[0] as { threadIds: string[] }
      ).threadIds.sort(),
    ).toEqual(["thr_one", "thr_two"]);
  });

  it("routes deletion through the host's confirmation", async () => {
    const ran: string[] = [];
    render(
      [thread({ id: "thr_del", title: "Delete me" })],
      undefined,
      recordLifecycleActions(ran),
    );
    fireEvent.contextMenu(await screen.findByText("Delete me"));
    const menu = await screen.findByRole("menu", { name: "Thread actions" });
    fireEvent.click(within(menu).getByText("Delete"));
    await waitFor(() => expect(ran).toEqual(["bb--core/delete thr_del"]));
  });
});

describe("card metadata", () => {
  it("always shows the provider glyph, even without a branch", async () => {
    render([thread({ id: "thr_p", providerId: "claude-code" })]);
    expect(await screen.findByLabelText("Claude Code")).toBeDefined();
  });

  it("shows the Pi mark for pi threads", async () => {
    render([thread({ id: "thr_pi", providerId: "pi" })]);
    expect(await screen.findByLabelText("Pi")).toBeDefined();
  });

  it("falls back to a neutral glyph for an unknown provider", async () => {
    render([thread({ id: "thr_p", providerId: "some-new-agent" })]);
    expect(await screen.findByLabelText("some-new-agent")).toBeDefined();
  });

  it("keeps the usual machine and branch in the hover details", async () => {
    render([
      thread({
        id: "thr_b",
        host: {
          id: "host_1",
          name: "Sawyer's MacBook",
          experimental_icon: "laptop",
        },
        environment: {
          id: "env_1",
          name: "Worktree",
          branchName: "bb/feature",
          path: null,
          isWorktree: null,
          workspaceDisplayKind: "managed-worktree",
          providerId: "git-worktree",
        },
      }),
    ]);
    expect((await screen.findByRole("link")).getAttribute("title")).toBe(
      "A thread\nFinished\nSawyer's MacBook · bb/feature",
    );
    expect(screen.queryByText(/bb\/feature|Sawyer/)).toBeNull();
  });

  it("shows how long ago the reply finished", async () => {
    render([
      thread({
        id: "thr_t",
        latestAttentionAt: Date.now() - (3 * 3_600_000 + 60_000),
        updatedAt: Date.now(),
      }),
    ]);
    expect(await screen.findByText("3h")).toBeDefined();
  });

  it("says Working in place of the age and the machine while work runs", async () => {
    render([
      thread({
        id: "thr_run",
        status: "active",
        runtimeStatus: "active",
        indicator: "runtime",
        host: { id: "h", name: "Windows", experimental_icon: "desktop" },
        latestAttentionAt: Date.now() - (3 * 3_600_000 + 60_000),
      }),
    ]);
    const card = (await screen.findByText("Working")).closest("li")!;
    expect(card.querySelector("[data-t3-mark]")).not.toBeNull();
    expect(screen.queryByText("3h")).toBeNull();
    expect(screen.queryByText("Windows")).toBeNull();
  });

  it("keeps the age label for an unrecognized indicator", async () => {
    render([
      thread({
        id: "thr_new",
        indicator: "something-bb-ships-later" as never,
        latestAttentionAt: Date.now() - (3 * 3_600_000 + 60_000),
      }),
    ]);
    expect(await screen.findByText("3h")).toBeDefined();
  });
});

describe("attention states", () => {
  it.each([
    ["waiting-for-input", "needs_you", "Needs your answer"],
    ["unread-error", "failed", "Failed"],
  ] as const)(
    "names the %s state on the card",
    async (indicator, state, phrase) => {
      render([thread({ id: "thr_state", indicator })]);
      const line = (await screen.findByText(phrase)).closest(
        "[data-t3-fit]",
      )!.parentElement!;
      expect(line.querySelector(`[data-t3-state="${state}"]`)).not.toBeNull();
    },
  );

  it("highlights Done in the corner of a finished thread until it is opened", async () => {
    render([
      thread({
        id: "thr_done",
        title: "Unread one",
        indicator: "unread-success",
        indicatorLabel: "Unread thread succeeded",
        isUnread: true,
        latestAttentionAt: Date.now() - (3 * 3_600_000 + 60_000),
      }),
    ]);
    const line = (await screen.findByText("Finished")).closest(
      "[data-t3-fit]",
    )!.parentElement!;
    expect(line.querySelector('[data-t3-state="finished"]')).not.toBeNull();
    expect(screen.getByText("Unread one").className).toContain("font-medium");
    const done = screen.getByText("Done").parentElement!;
    expect(done.className).toContain("text-timeline-accent");
    expect(screen.queryByText("3h")).toBeNull();
    cleanup();

    render([
      thread({
        id: "thr_done",
        title: "Unread one",
        latestAttentionAt: Date.now() - (3 * 3_600_000 + 60_000),
      }),
    ]);
    expect(await screen.findByText("3h")).toBeDefined();
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("says New in the corner when an unopened reply needs you", async () => {
    render([
      thread({
        id: "thr_new",
        indicator: "unread-success",
        isUnread: true,
        queuedWork: "failed",
      }),
    ]);
    const mark = (await screen.findByText("New")).parentElement!;
    expect(mark.className).toContain("text-timeline-accent");
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("highlights a finished child on its row and on the parent's summary", async () => {
    render([
      thread({ id: "thr_parent", title: "Parent" }),
      thread({
        id: "thr_child",
        title: "Child",
        parentThreadId: "thr_parent",
        indicator: "unread-success",
        isUnread: true,
      }),
    ]);
    const toggle = await screen.findByLabelText("Child threads: 1 done");
    const mark = (root: Element) =>
      root.querySelector('[data-t3-state="finished"]')!.className;
    expect(mark(toggle.parentElement!)).toContain("text-timeline-accent");
    expect(screen.getByText("1 done").className).toContain(
      "text-timeline-accent",
    );
    fireEvent.click(screen.getByText("1 done"));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    const row = (await screen.findByText("Child")).closest(
      "[data-t3-child-row]",
    )!;
    expect(mark(row)).toContain("text-timeline-accent");
  });

  it("moves the working dots to the corner and leaves the word on the line", async () => {
    render([thread({ id: "thr_busy", indicator: "runtime" })]);
    const line = (await screen.findByText("Working")).closest(
      "[data-t3-fit]",
    )!.parentElement!;
    const marks = document.querySelectorAll('[data-t3-state="working"]');
    expect(marks).toHaveLength(1);
    expect(line.contains(marks[0]!)).toBe(false);
  });

  it("keeps the unsent draft mark in the corner", async () => {
    render([
      thread({
        id: "thr_draft",
        indicator: "draft",
        indicatorLabel: "Unsent draft",
      }),
    ]);
    expect(await screen.findByLabelText("Unsent draft")).toBeDefined();
    expect(screen.getByText("Finished")).toBeDefined();
  });
});

describe("pull request badge", () => {
  const withPr = (attention: string, state = "open") =>
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({
            id: "thr_pr",
            environment: {
              id: "env_pr",
              name: "Worktree",
              branchName: "bb/flake",
              path: null,
              isWorktree: null,
              workspaceDisplayKind: "managed-worktree",
              providerId: "git-worktree",
            },
          }),
        ],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      rpc: {
        ...preferencesRpc(),
        listLifecycle: () => ({ rows: [] }),
        pullRequests: (input: unknown) =>
          Object.fromEntries(
            (input as { keys: string[] }).keys.map((key) => [
              key,
              {
                outcome: "available",
                pullRequest: {
                  number: 412,
                  title: "Fix the flake",
                  url: "https://github.com/o/r/pull/412",
                  state,
                  attention,
                },
              },
            ]),
          ),
      },
    });

  it("links the PR number out to the git host", async () => {
    withPr("none");
    const badge = await screen.findByRole("link", { name: "#412" });
    expect(badge.getAttribute("href")).toBe("https://github.com/o/r/pull/412");
    expect(badge.getAttribute("title")).toBe("Fix the flake");
  });

  it("shows no badge when the branch has no PR", async () => {
    render([thread({ id: "thr_nopr" })]);
    await screen.findByText("A thread");
    expect(screen.queryByRole("link", { name: /^#/ })).toBeNull();
  });

  it("colors the badge from the attention state", async () => {
    const failing = withPr("checks_failed");
    expect(
      (await screen.findByRole("link", { name: "#412" })).className,
    ).toContain("destructive");
    failing.unmount();

    withPr("ready_to_merge");
    expect(
      (await screen.findByRole("link", { name: "#412" })).className,
    ).toContain("success");
  });
});

describe("recap status on cards", () => {
  type Status = { state: string; phrase: string; generatedAt: number };
  const windows = { id: "h", name: "Windows", experimental_icon: "desktop" };
  const mac = { id: "m", name: "Mac", experimental_icon: "laptop" };

  function renderWithRecaps(
    threads: PluginSidebarThread[],
    statuses: Record<string, Status>,
    preferences: Partial<SidebarPreferences> = {},
    activeThreadId: string | null = null,
  ) {
    return renderSlot(
      inbox,
      { ...listProps, activeThreadId },
      {
        sidebarThreads: {
          status: "ready",
          threads,
          projects: [
            {
              id: "proj_1",
              name: "bb",
              isPersonal: false,
              href: "/projects/proj_1",
              settingsHref: "/projects/proj_1/settings",
            },
          ],
        },
        rpc: {
          ...preferencesRpc(preferences),
          listLifecycle: () => ({ rows: [] }),
          recap_statuses: (input: unknown) =>
            Object.fromEntries(
              (input as { keys: string[] }).keys.map((key) => [
                key,
                statuses[key] ?? null,
              ]),
            ),
        },
      },
    );
  }

  it("shows the phrase instead of the usual machine, which stays in the hover details", async () => {
    renderWithRecaps(
      [
        thread({ id: "a", title: "Ask", host: windows }),
        thread({ id: "b", title: "Look", host: windows }),
        thread({ id: "c", title: "Elsewhere", host: mac }),
        thread({ id: "d", title: "Quiet", host: windows }),
      ],
      {
        a: {
          state: "needs_you",
          phrase: "Which date format?",
          generatedAt: 200,
        },
        b: { state: "done", phrase: "Export shipped", generatedAt: 200 },
        c: { state: "look", phrase: "Check the export", generatedAt: 200 },
      },
    );
    const asks = (await screen.findByText("Which date format?")).closest("li")!;
    expect(within(asks).getByText("Needs you:")).toBeDefined();
    expect(within(asks).queryByText("Windows")).toBeNull();
    expect(within(asks).getByRole("link").getAttribute("title")).toBe(
      "Ask\nNeeds you: Which date format?\nWindows",
    );
    const elsewhere = screen.getByText("Check the export").closest("li")!;
    expect(within(elsewhere).getByText("Mac")).toBeDefined();
    const quiet = screen.getByText("Quiet").closest("li")!;
    expect(within(quiet).getByText("Finished")).toBeDefined();
    expect(within(quiet).queryByText("Windows")).toBeNull();
  });

  const family = [
    thread({ id: "p", title: "Parent" }),
    ...["one", "two", "three", "four", "five"].map((id, index) =>
      thread({
        id,
        title: `Worker ${id}`,
        parentThreadId: "p",
        createdAt: index,
        status: "active",
        runtimeStatus: "active",
        indicator: "runtime",
      }),
    ),
    thread({ id: "asks", title: "Asker", parentThreadId: "p" }),
    thread({ id: "over", title: "Ended", parentThreadId: "p" }),
  ];
  const asking = {
    asks: { state: "needs_you", phrase: "Pick a name?", generatedAt: 200 },
  };

  it("opens and closes nested threads from the summary line and folds the rest", async () => {
    const rendered = renderWithRecaps(family, asking);
    const toggle = await screen.findByRole("button", {
      name: "Child threads: 1 needs you, 5 working, 1 done",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Asker")).toBeNull();

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-expanded")).toBe("true"),
    );
    expect(rendered.inspection.navigateCalls).toEqual([]);
    const titles = () =>
      [...document.querySelectorAll("[data-t3-child-row]")].map(
        (row) => row.firstElementChild!.textContent,
      );
    expect(titles()).toEqual([
      "Asker",
      "Worker one",
      "Worker two",
      "Worker three",
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "2 more working, 1 done" }),
    );
    expect(titles()).toHaveLength(7);
    expect(titles().at(-1)).toBe("Ended");
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(titles()).toHaveLength(4);

    fireEvent.click(toggle);
    await waitFor(() => expect(titles()).toHaveLength(0));
  });

  it("keeps the open child in view and the parent's own question on its card", async () => {
    renderWithRecaps(
      family,
      {
        ...asking,
        p: { state: "needs_you", phrase: "Merge it all?", generatedAt: 200 },
      },
      {},
      "over",
    );
    expect(await screen.findByText("Merge it all?")).toBeDefined();
    expect(await screen.findByText("Ended")).toBeDefined();
  });

  it("sorts by Needs me from the stored statuses, counting nested threads", async () => {
    renderWithRecaps(
      [
        thread({ id: "x", title: "Done one", createdAt: 9 }),
        thread({ id: "y", title: "Review one", createdAt: 8 }),
        ...family,
      ],
      {
        ...asking,
        x: { state: "done", phrase: "Shipped", generatedAt: 200 },
        y: { state: "look", phrase: "Read it", generatedAt: 200 },
      },
      { sortOrder: "needs" },
    );
    await screen.findByText("Read it");
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("listitem")
          .map((row) => row.querySelector("a")?.getAttribute("aria-label")),
      ).toEqual(["Parent", "Review one", "Done one"]),
    );
  });
});

describe("thread nesting eligibility", () => {
  it("rejects self, ancestors, missing parents, and archived targets", async () => {
    const { canNestThread } = await import("./threadNesting");
    const rows = [
      thread({ id: "root" }),
      thread({ id: "child", parentThreadId: "root" }),
      thread({ id: "leaf", parentThreadId: "child" }),
      thread({ id: "archived", isArchived: true }),
      thread({ id: "other", projectId: "proj_other" }),
    ];
    expect(canNestThread(rows, "root", "root")).toBe(false);
    expect(canNestThread(rows, "root", "leaf")).toBe(false);
    expect(canNestThread(rows, "child", "root")).toBe(false);
    expect(canNestThread(rows, "other", "missing")).toBe(false);
    expect(canNestThread(rows, "other", "archived")).toBe(false);
    expect(canNestThread(rows, "other", "child")).toBe(true);
  });

  it("lists the same move targets as the per-pair check", async () => {
    const { nestingCandidates } = await import("./threadNesting");
    const rows = [
      thread({ id: "root" }),
      thread({ id: "child", parentThreadId: "root" }),
      thread({ id: "leaf", parentThreadId: "child" }),
      thread({ id: "archived", isArchived: true }),
      thread({ id: "other", projectId: "proj_other" }),
    ];
    const ids = (threadId: string) =>
      nestingCandidates(rows, threadId).map((row) => row.id);
    expect(ids("root")).toEqual(["other"]);
    expect(ids("leaf")).toEqual(["root", "other"]);
    expect(ids("other")).toEqual(["root", "child", "leaf"]);
  });
});

describe("plugin row statuses", () => {
  it("draws the Always on mark after that thread's title and leaves other plugins' statuses out", async () => {
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({
            id: "thr_watch",
            title: "Vars watcher",
            displayTitle: "Vars watcher",
          }),
          thread({
            id: "thr_plain",
            title: "Plain thread",
            displayTitle: "Plain thread",
          }),
          thread({
            id: "thr_todo",
            title: "Todo thread",
            displayTitle: "Todo thread",
          }),
        ],
        projects: [
          {
            id: "proj_1",
            name: "bb",
            isPersonal: false,
            href: "/projects/proj_1",
            settingsHref: "/projects/proj_1/settings",
          },
        ],
      },
      sidebarRowStatuses: {
        thr_watch: { icon: "AlwaysOnAlive", label: "Always on: listening" },
        thr_todo: { icon: "ListTodo", label: "3/5 todos" },
      },
      rpc: { ...preferencesRpc(), listLifecycle: () => ({ rows: [] }) },
    });
    const mark = await screen.findByRole("img", {
      name: "Always on: listening",
    });
    expect(mark.parentElement?.textContent).toContain("Vars watcher");
    expect(screen.getAllByRole("img", { name: /Always on/ })).toHaveLength(1);
    expect(screen.queryByRole("img", { name: "3/5 todos" })).toBeNull();
  });
});
