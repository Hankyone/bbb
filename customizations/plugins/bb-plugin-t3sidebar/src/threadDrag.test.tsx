// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { toast } from "sonner";
import { defaultSidebarPreferences } from "./preferences";
import { resetSidebarPreferencesForTests } from "./useSidebarPreferences";
import { resetProjectScopeForTests } from "./projectScope";

const app = await loadPluginApp(() => import("../app"));
const inbox = app.threadLists[0]!;

function thread(overrides: Partial<PluginSidebarThread>): PluginSidebarThread {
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
    href: "/threads/thr_1",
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

const threads = [
  thread({ id: "parent", title: "Parent" }),
  thread({ id: "child", title: "Child", parentThreadId: "parent" }),
  thread({ id: "other", title: "Other", projectId: "proj_2" }),
  thread({ id: "away", title: "Away", projectId: "proj_3" }),
];
const projects = ["One", "Two", "Three", "Empty"].map((name, index) => ({
  id: `proj_${index + 1}`,
  name,
  isPersonal: false,
  href: `/projects/proj_${index + 1}`,
  settingsHref: `/projects/proj_${index + 1}/settings`,
}));

function setup(
  move = vi.fn(async (_input: unknown) => ({
    movedThreadIds: [],
    movedEnvironmentIds: [],
  })),
) {
  const nest = vi.fn((_input: unknown) => ({ ok: true }));
  renderSlot(
    inbox,
    {
      activeThreadId: null,
      activeProjectId: null,
      isCompactViewport: false,
      onNavigate: () => {},
      experimental_scrollElement: document.createElement("div"),
    },
    {
      sidebarThreads: { status: "ready", threads, projects },
      sdk: { threads: { experimental_moveToProject: move } },
      rpc: {
        getPreferences: () => ({
          ...defaultSidebarPreferences,
          expandedThreadIds: ["parent"],
          shelvedProjectIds: ["proj_3"],
        }),
        listLifecycle: () => ({ rows: [] }),
        moveThread: nest,
      },
    },
  );
  return { move, nest };
}

async function drag(threadId: string, drop: string) {
  const find = (selector: string) =>
    waitFor(() => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`${selector} is not on screen`);
      return element;
    });
  const source = await find(`[data-sidebar-thread-id="${threadId}"]`);
  const tile = await find(`[data-t3-project-drop="${drop}"]`);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => tile,
  });
  const pointer = { pointerId: 1, button: 0, pointerType: "mouse" };
  fireEvent.pointerDown(source, { ...pointer, clientX: 10, clientY: 200 });
  fireEvent.pointerMove(window, { ...pointer, clientX: 20, clientY: 20 });
  const highlighted = tile.hasAttribute("data-t3-drop-target");
  fireEvent.pointerUp(window, { ...pointer, clientX: 20, clientY: 20 });
  return highlighted;
}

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

afterEach(() => {
  cleanup();
  resetSidebarPreferencesForTests();
  resetProjectScopeForTests();
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("dragging a thread onto a project", () => {
  it("moves the thread and leaves nesting alone", async () => {
    const { move, nest } = setup();
    expect(await drag("parent", "proj_2")).toBe(true);
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        threadIds: ["parent"],
        projectId: "proj_2",
      }),
    );
    expect(nest).not.toHaveBeenCalled();
  });

  it("takes a nested thread out of its parent once it has moved", async () => {
    const { move, nest } = setup();
    await drag("child", "proj_2");
    await waitFor(() => expect(nest).toHaveBeenCalledTimes(1));
    expect(nest.mock.calls[0]?.[0]).toEqual({
      threadId: "child",
      parentThreadId: null,
    });
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("does nothing on the thread's own project", async () => {
    const { move, nest } = setup();
    expect(await drag("parent", "proj_1")).toBe(false);
    expect(move).not.toHaveBeenCalled();
    expect(nest).not.toHaveBeenCalled();
  });

  it("explains a refused move and keeps the thread nested", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    const { nest } = setup(
      vi.fn(async () => {
        throw Object.assign(new Error("HTTP 409: shared"), {
          code: "thread_move_shared_workspace",
        });
      }),
    );
    await drag("child", "proj_2");
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error).toHaveBeenCalledWith("Couldn't move the thread to Two", {
      description: expect.stringContaining(
        "shares a folder with other threads",
      ),
    });
    expect(nest).not.toHaveBeenCalled();
  });

  it("offers every other project when dropped on Others", async () => {
    const { move } = setup();
    await drag("parent", "others");
    expect(await screen.findByText("Move to project")).toBeDefined();
    expect(screen.queryByRole("option", { name: "One" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Empty" }));
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        threadIds: ["parent"],
        projectId: "proj_4",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Move to project")).toBeNull(),
    );
  });
});
