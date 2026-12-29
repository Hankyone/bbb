// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { POINTER_COARSE_QUERY } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { COMPACT_VIEWPORT_QUERY } from "@bb/shared-ui/hooks/use-compact-viewport";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type {
  Machine,
  ProjectCard,
  ProjectGit,
  ProjectLocation,
  RemovalPlan,
} from "./lib/contract";
import { sortCards } from "./lib/sort";

const app = await loadPluginApp(() => import("./app"));
const section = app.homepageSections[0]!;

function machine(
  hostName: string,
  state: Partial<ProjectLocation> = {},
): ProjectLocation {
  return {
    hostId: `host_${hostName}`,
    hostName,
    path: `/${hostName}/project`,
    branch: "main",
    upstream: true,
    dirty: 0,
    insertions: 0,
    deletions: 0,
    ahead: 0,
    behind: 0,
    remote: true,
    upstreamAt: null,
    upstreamSubject: null,
    git: "ok",
    offline: false,
    ...state,
  };
}

const MACHINES: Machine[] = [
  { hostId: "host_Mac", name: "Mac", platform: "darwin", connected: true },
  { hostId: "host_Windows", name: "Windows", platform: "win32", connected: true },
];

function card(
  id: string,
  priority: ProjectCard["priority"] = 0,
  locations: ProjectLocation[] = [],
): ProjectCard {
  return {
    id,
    name: id,
    priority,
    hidden: false,
    kind: "standard",
    remote: null,
    locations,
  };
}

function gitOf({ id, locations }: ProjectCard): ProjectGit {
  return { id, locations };
}

function withBoard<Handlers extends object>(handlers: Handlers) {
  return {
    refresh: () => ({ projects: [], machines: MACHINES }),
    icons: () => ({ icons: [] }),
    ...handlers,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("main Projects list", () => {
  it("shows cached rows at once, then fills in fresh git details without reverting a priority change", async () => {
    let finishRefresh = (_: {
      projects: ProjectGit[];
      machines: Machine[];
    }) => {};
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({
            cards: sortCards([
              card("Alpha", 1, [machine("Mac", { branch: "cached" })]),
              card("Beta", 0, [machine("Mac", { git: "unknown", branch: null })]),
            ]),
            machines: MACHINES,
          }),
          refresh: () =>
            new Promise<{ projects: ProjectGit[]; machines: Machine[] }>((resolve) => {
              finishRefresh = resolve;
            }),
          setPriority: ({ priority }: { priority: number }) => ({
            priority,
            hidden: false,
          }),
        }),
      },
    );
    const subtitles = () =>
      [...rendered.container.querySelectorAll(".project-board-item")].map(
        (row) =>
          `${row.querySelector("strong")?.textContent}:${row.querySelector(".project-board-cell")?.textContent}`,
      );
    await waitFor(() =>
      expect(subtitles()).toEqual(["Alpha:✓cached", "Beta:…"]),
    );
    expect(screen.queryByText("Loading…")).toBeNull();
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Recent threads in Beta" }),
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Two stars" }));
    await waitFor(() =>
      expect(subtitles()).toEqual(["Beta:…", "Alpha:✓cached"]),
    );
    act(() =>
      finishRefresh({
        projects: [
          gitOf(card("Alpha", 0, [machine("Mac", { dirty: 3 })])),
          gitOf(card("Beta", 0, [machine("Mac", { branch: "dev" })])),
        ],
        machines: MACHINES,
      }),
    );
    await waitFor(() =>
      expect(subtitles()).toEqual(["Beta:✓dev", "Alpha:Commit 3 files"]),
    );
    expect(screen.getByRole("button", { name: "Commit 3 files" })).toBeTruthy();
    expect(
      rendered.container
        .querySelector(".project-board-item .project-board-row")
        ?.getAttribute("data-priority"),
    ).toBe("2");
  });

  it("loads every project icon in one request and reuses it when the board mounts again", async () => {
    const options = {
      rpc: withBoard({
        list: () => ({
          cards: [card("IconProject"), card("SecondProject")],
          machines: MACHINES,
        }),
        icons: ({ projectIds }: { projectIds: string[] }) => ({
          icons: projectIds.map((projectId) => ({
            projectId,
            src: `data:image/png;base64,${projectId}`,
            unavailable: false,
          })),
        }),
      }),
    };
    const first = renderSlot(section, {}, options);
    await waitFor(() =>
      expect(
        first.container
          .querySelector("img.project-board-icon")
          ?.getAttribute("src"),
      ).toBe("data:image/png;base64,IconProject"),
    );
    first.unmount();
    const second = renderSlot(section, {}, options);
    await screen.findByRole("button", { name: "Actions for IconProject" });
    expect(
      second.container
        .querySelector("img.project-board-icon")
        ?.getAttribute("src"),
    ).toBe("data:image/png;base64,IconProject");
    expect(
      [...first.inspection.rpcCalls, ...second.inspection.rpcCalls].filter(
        (call) => call.method === "icons",
      ),
    ).toEqual([
      {
        method: "icons",
        input: { projectIds: ["IconProject", "SecondProject"] },
      },
    ]);
  });

  it("realizes every priority choice after the phone drawer opens without hiding the app", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches:
        query === POINTER_COARSE_QUERY || query === COMPACT_VIEWPORT_QUERY,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({ cards: [card("Alpha", 1)], machines: MACHINES }),
          setPriority: ({ priority }: { priority: number }) => ({
            priority,
            hidden: false,
          }),
        }),
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Alpha" }),
    );
    expect(
      document
        .querySelector("[data-persistent-drawer-content]")
        ?.getAttribute("data-state"),
    ).toBe("open");
    expect(
      screen.queryByRole("menuitemradio", { name: "Two stars" }),
    ).toBeNull();
    act(() => frames.shift()?.(0));
    act(() => frames.shift()?.(16));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);
    expect(
      rendered.container.closest('[aria-hidden="true"], [inert]'),
    ).toBeNull();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Two stars" }));
    await waitFor(() =>
      expect(
        rendered.container
          .querySelector(".project-board-row")
          ?.getAttribute("data-priority"),
      ).toBe("2"),
    );
    expect(rendered.navigateCalls).toEqual([]);
  });

  it("offers hiding and recent threads for Personal without unsupported stars", async () => {
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({
            cards: [{ ...card("Personal"), kind: "personal" }],
            machines: MACHINES,
          }),
        }),
      },
    );
    fireEvent.contextMenu(
      await screen.findByRole("button", { name: "Recent threads in Personal" }),
    );
    expect(screen.getByRole("menuitemradio", { name: "Hidden" })).toBeTruthy();
    expect(
      screen.queryByRole("menuitemradio", { name: "One star" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitemradio", { name: "Two stars" }),
    ).toBeNull();
    expect(rendered.navigateCalls).toEqual([]);
  });

  it("sets exact priorities from right-click and the star without cycling or opening a thread", async () => {
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({
            cards: sortCards([card("Alpha", 1), card("Beta")]),
            machines: MACHINES,
          }),
          setPriority: ({ priority }: { priority: number }) => ({
            priority,
            hidden: false,
          }),
        }),
      },
    );
    fireEvent.contextMenu(
      await screen.findByRole("button", { name: "Recent threads in Beta" }),
    );
    expect(
      screen
        .getByRole("menuitemradio", { name: "No star" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Two stars" }));
    await waitFor(() =>
      expect(
        [
          ...rendered.container.querySelectorAll(".project-board-open strong"),
        ].map((el) => el.textContent),
      ).toEqual(["Beta", "Alpha"]),
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Actions for Beta" }),
      { key: "Enter" },
    );
    expect(
      await screen
        .findByRole("menuitemradio", { name: "Two stars" })
        .then((el) => el.getAttribute("aria-checked")),
    ).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "No star" }));
    await waitFor(() =>
      expect(
        [
          ...rendered.container.querySelectorAll(".project-board-open strong"),
        ].map((el) => el.textContent),
      ).toEqual(["Alpha", "Beta"]),
    );
    expect(
      rendered.inspection.rpcCalls
        .filter((call) => call.method === "setPriority")
        .map((call) => call.input),
    ).toEqual([
      { projectId: "Beta", priority: 2 },
      { projectId: "Beta", priority: 0 },
    ]);
    expect(rendered.navigateCalls).toEqual([]);
    expect(
      rendered.container.closest('[aria-hidden="true"], [inert]'),
    ).toBeNull();
  });

  it("hides projects, reveals hidden entries, and restores an exact priority", async () => {
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({
            cards: [card("Alpha", 2), { ...card("Beta"), hidden: true }],
            machines: MACHINES,
          }),
          setHidden: ({ hidden }: { hidden: boolean }) => ({ hidden }),
          setPriority: ({ priority }: { priority: number }) => ({
            priority,
            hidden: false,
          }),
        }),
      },
    );
    const alpha = await screen.findByRole("button", {
      name: "Actions for Alpha",
    });
    expect(
      screen.queryByRole("button", { name: "Actions for Beta" }),
    ).toBeNull();
    fireEvent.contextMenu(alpha);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Hidden" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Actions for Alpha" }),
      ).toBeNull(),
    );
    const toggle = screen.getByRole("button", { name: "Show hidden (2)" });
    fireEvent.click(toggle);
    const hiddenGroup = screen.getByRole("group", { name: "Hidden projects" });
    const hiddenNames = () =>
      [...hiddenGroup.querySelectorAll(".project-board-open strong")].map(
        (name) => name.textContent,
      );
    expect(hiddenNames()).toEqual(["Alpha", "Beta"]);
    expect(
      toggle.compareDocumentPosition(hiddenGroup) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.contextMenu(
      within(hiddenGroup).getByRole("button", { name: "Actions for Alpha" }),
    );
    expect(
      screen
        .getByRole("menuitemradio", { name: "Hidden" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "One star" }));
    await waitFor(() => expect(hiddenNames()).toEqual(["Beta"]));
    expect(
      screen
        .getByRole("button", { name: "Actions for Alpha" })
        .closest('[role="group"]'),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide hidden (1)" }));
    expect(
      screen.getByRole("button", { name: "Actions for Alpha" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Actions for Beta" }),
    ).toBeNull();
    expect(rendered.navigateCalls).toEqual([]);
  });

  it("keeps the saved choice when hiding fails and allows retry", async () => {
    let failing = true;
    renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({ cards: [card("Alpha", 1)], machines: MACHINES }),
          setHidden: ({ hidden }: { hidden: boolean }) => {
            if (failing) throw new Error("Save failed");
            return { hidden };
          },
        }),
      },
    );
    fireEvent.contextMenu(
      await screen.findByRole("button", { name: "Actions for Alpha" }),
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Hidden" }));
    await screen.findByText("Save failed");
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Actions for Alpha" }),
    );
    expect(
      screen
        .getByRole("menuitemradio", { name: "One star" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    failing = false;
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Hidden" }));
    await screen.findByRole("button", { name: "Show hidden (1)" });
  });

  it("shows each machine and GitHub at a glance, syncs one cell, and syncs a whole machine after confirming", async () => {
    const now = Date.now();
    let pulled = false;
    let committed = false;
    const alpha = (): ProjectCard => ({
      ...card("Alpha", 0, [
        machine("Mac", {
          dirty: committed ? 0 : 2,
          insertions: committed ? 0 : 1800,
          deletions: committed ? 0 : 32,
        }),
        machine("Windows", {
          behind: pulled ? 0 : 24,
          upstreamAt: now - 2 * 60 * 60 * 1000,
          upstreamSubject: "Ship it",
        }),
      ]),
      remote: "git@github.com:me/alpha.git",
    });
    const beta = card("Beta", 0, [
      machine("Mac", { ahead: 1, behind: 2, branch: "feature" }),
    ]);
    const gamma = card("Gamma", 0, [
      machine("Mac", { upstream: false, remote: false }),
    ]);
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({
            cards: [alpha(), beta, gamma],
            machines: MACHINES,
          }),
          refresh: () => ({
            projects: [gitOf(alpha()), gitOf(beta), gitOf(gamma)],
            machines: MACHINES,
          }),
          sync: ({ projectId, hostId }: { projectId: string; hostId: string }) => {
            if (projectId === "Beta")
              return {
                ok: false,
                steps: [],
                error: "Mac: CONFLICT (content): Merge conflict in a.txt",
              };
            if (hostId === "host_Windows") pulled = true;
            else committed = true;
            return {
              ok: true,
              steps: [
                hostId === "host_Windows"
                  ? { hostName: "Windows", action: "pull", message: null }
                  : { hostName: "Mac", action: "commit", message: "Add login" },
              ],
              error: null,
            };
          },
        }),
      },
    );
    const cells = (name: string) =>
      [
        ...(screen
          .getByRole("button", { name: `Actions for ${name}` })
          .closest(".project-board-row")
          ?.querySelectorAll(".project-board-cell") ?? []),
      ].map((cell) => cell.textContent);
    await waitFor(() =>
      expect(cells("Alpha")).toEqual(["Commit +1.8k −32", "Pull ↓24", "2h ago"]),
    );
    expect(cells("Beta")).toEqual(["Merge ↑1 ↓2feature", "", "not published"]);
    expect(cells("Gamma")).toEqual(["local only", "", "no remote"]);
    expect(
      [
        ...rendered.container.querySelectorAll(
          ".project-board-head .project-board-cell",
        ),
      ].map((cell) => cell.textContent),
    ).toEqual(["MacSync 1", "WindowsSync 1", "GitHub"]);
    expect(screen.getByRole("link", { name: "2h ago" }).getAttribute("href")).toBe(
      "https://github.com/me/alpha",
    );
    expect(
      screen.getByText("1 project to sync · 1 to merge"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Pull ↓24" }));
    await screen.findByText("Windows pulled");
    await waitFor(() => expect(cells("Alpha")[1]).toBe("✓"));

    fireEvent.click(screen.getByRole("button", { name: "Merge ↑1 ↓2" }));
    expect(
      (await screen.findByText(/Merge conflict in a\.txt/)).closest("li")
        ?.getAttribute("data-ok"),
    ).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Sync 1" }));
    expect(
      screen.getByRole("region", { name: "Confirm sync" }).textContent,
    ).toContain("Sync 1 project on Mac: commit 1.");
    fireEvent.click(screen.getByRole("button", { name: "Sync 1 project" }));
    await screen.findByText(/Mac committed “Add login”/);
    await screen.findByText("1 to merge");
    expect(
      rendered.inspection.rpcCalls
        .filter((call) => call.method === "sync")
        .map((call) => call.input),
    ).toEqual([
      { projectId: "Alpha", hostId: "host_Windows", merge: false },
      { projectId: "Beta", hostId: "host_Mac", merge: true },
      { projectId: "Alpha", hostId: "host_Mac", merge: false },
    ]);
    expect(rendered.navigateCalls).toEqual([]);
  });

  it("refuses to trash folders until every machine is backed up, then deletes the project", async () => {
    const blocked: RemovalPlan = {
      canTrash: false,
      locations: [
        {
          hostId: "host_Mac",
          hostName: "Mac",
          path: "/Mac/project",
          status: "unsaved-work",
          detail: "1 unpushed commit",
        },
        {
          hostId: "host_Windows",
          hostName: "Windows",
          path: "C:\\project",
          status: "backed-up",
          detail: "Everything is on the remote",
        },
      ],
    };
    let plan = blocked;
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({
            cards: [card("Alpha", 0, [machine("Mac")]), card("Beta")],
            machines: MACHINES,
          }),
          removalPlan: () => plan,
          remove: () => ({ ok: true, error: null }),
        }),
      },
    );
    fireEvent.contextMenu(
      await screen.findByRole("button", { name: "Actions for Alpha" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete project…" }));
    await screen.findByText("1 unpushed commit");
    const trash = screen.getByRole("button", {
      name: "Delete project and threads permanently",
    }) as HTMLButtonElement;
    expect(trash.disabled).toBe(true);
    expect(screen.getByText(/permanently deletes Alpha and all its threads/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /bb only/ })).toBeNull();
    plan = {
      canTrash: true,
      locations: blocked.locations.map((location) => ({
        ...location,
        status: "backed-up",
        detail: "Everything is on the remote",
      })),
    };
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Delete project and threads permanently",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Delete project and threads permanently" }),
    );
    await screen.findByText("Deleted Alpha and moved its folders to the Trash");
    expect(
      screen.queryByRole("button", { name: "Actions for Alpha" }),
    ).toBeNull();
    expect(
      rendered.inspection.rpcCalls
        .filter((call) => call.method === "remove")
        .map((call) => call.input),
    ).toEqual([{ projectId: "Alpha" }]);
  });

  it("archives a project into the hidden list without deleting it", async () => {
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({
            cards: [card("Alpha", 1, [machine("Mac")]), card("Beta")],
            machines: MACHINES,
          }),
          archive: () => ({ archivedThreads: 44, hidden: true }),
        }),
      },
    );
    fireEvent.contextMenu(
      await screen.findByRole("button", { name: "Actions for Alpha" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive project…" }));
    expect(screen.getByText(/Nothing is deleted/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Archive project" }));
    await screen.findByText("Archived Alpha: 44 threads archived, project hidden");
    expect(
      screen.queryByRole("button", { name: "Actions for Alpha" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show hidden (1)" }));
    expect(
      within(
        screen.getByRole("group", { name: "Hidden projects" }),
      ).getByRole("button", { name: "Actions for Alpha" }),
    ).toBeTruthy();
    expect(
      rendered.inspection.rpcCalls
        .filter((call) => call.method === "archive" || call.method === "remove")
        .map((call) => call),
    ).toEqual([{ method: "archive", input: { projectId: "Alpha" } }]);
  });

  it("opens recent threads inline, navigates to archived threads, and refreshes when reopened", async () => {
    let count = 0;
    const rendered = renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({ cards: [card("Alpha")], machines: MACHINES }),
          recentThreads: () => ({
            threads: [
              {
                id: `thr_${++count}`,
                title: `Recent ${count}`,
                updatedAt: 1_788_560_000_000,
                archived: true,
              },
            ],
          }),
        }),
      },
    );
    const clock = await screen.findByRole("button", {
      name: "Recent threads in Alpha",
    });
    expect(count).toBe(0);
    fireEvent.click(clock);
    expect(clock.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(await screen.findByRole("button", { name: /Recent 1/ }));
    expect(rendered.navigateCalls).toEqual([
      { method: "toThread", threadId: "thr_1" },
    ]);
    expect(
      screen.getByRole("region", { name: "Recent threads in Alpha" }),
    ).toBeTruthy();
    fireEvent.click(clock);
    expect(screen.queryByRole("region")).toBeNull();
    fireEvent.click(clock);
    await screen.findByRole("button", { name: /Recent 2/ });
    expect(count).toBe(2);
  });

  it("retries failed recent-thread loads and handles an empty list", async () => {
    let count = 0;
    renderSlot(
      section,
      {},
      {
        rpc: withBoard({
          list: () => ({ cards: [card("Alpha")], machines: MACHINES }),
          recentThreads: () => {
            if (++count === 1) throw new Error("Offline");
            return { threads: [] };
          },
        }),
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Recent threads in Alpha" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.getByText("No threads yet")).toBeTruthy(),
    );
  });
});
