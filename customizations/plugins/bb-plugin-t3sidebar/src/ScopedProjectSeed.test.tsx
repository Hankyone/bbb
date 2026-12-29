// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { resetProjectScopeForTests, setProjectScope } from "./projectScope";

const app = await loadPluginApp(() => import("../app"));
const action = app.composerCustomizations.find(
  (entry) => entry.id === "scoped-project-seed",
)!.actions![0]!;

afterEach(async () => {
  cleanup();
  resetProjectScopeForTests();
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
});

const projects = [
  {
    id: "proj_a",
    name: "A",
    isPersonal: false,
    href: "/a",
    settingsHref: "/a/settings",
  },
];

it("keeps a cleared project when the composer remounts its actions", async () => {
  setProjectScope("proj_a");
  const slot = renderSlot(
    action,
    {},
    {
      composer: { scope: { kind: "new-thread", projectId: "proj_old" } },
      sidebarThreads: { projects },
    },
  );
  await waitFor(() => {
    expect(slot.composer.selections).toEqual([{ projectId: "proj_a" }]);
  });

  await slot.setComposerScope({
    kind: "new-thread",
    projectId: "proj_personal",
  });
  slot.rerender(<action.component key="new-thread/proj_personal" />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(slot.composer.selections).toEqual([{ projectId: "proj_a" }]);
});

it("seeds the pinned project again when a new composer opens", async () => {
  setProjectScope("proj_a");
  const options = {
    composer: {
      scope: { kind: "new-thread" as const, projectId: "proj_personal" },
    },
    sidebarThreads: { projects },
  };
  const first = renderSlot(action, {}, options);
  await waitFor(() => {
    expect(first.composer.selections).toEqual([{ projectId: "proj_a" }]);
  });
  first.unmount();
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  const second = renderSlot(action, {}, options);
  await waitFor(() => {
    expect(second.composer.selections).toEqual([{ projectId: "proj_a" }]);
  });
});

it("follows pinned project changes but preserves deliberate composer edits", async () => {
  setProjectScope("proj_a");
  const slot = renderSlot(
    action,
    {},
    {
      composer: { scope: { kind: "new-thread", projectId: "proj_old" } },
      sidebarThreads: {
        projects: [
          {
            id: "proj_a",
            name: "A",
            isPersonal: false,
            href: "/a",
            settingsHref: "/a/settings",
          },
          {
            id: "proj_b",
            name: "B",
            isPersonal: false,
            href: "/b",
            settingsHref: "/b/settings",
          },
        ],
      },
    },
  );

  await waitFor(() => {
    expect(slot.composer.selections).toEqual([{ projectId: "proj_a" }]);
  });

  await slot.setComposerScope({ kind: "new-thread", projectId: null });
  await slot.setComposerScope({ kind: "new-thread", projectId: "proj_old" });
  expect(slot.composer.selections).toEqual([{ projectId: "proj_a" }]);

  act(() => setProjectScope("proj_b"));
  await waitFor(() => {
    expect(slot.composer.selections).toEqual([
      { projectId: "proj_a" },
      { projectId: "proj_b" },
    ]);
  });
});

it("leaves the project an update draft opened the composer for", async () => {
  setProjectScope("proj_a");
  window.history.replaceState(
    null,
    "",
    "/?updateProject=proj_bb&updateVersion=0.50.1",
  );
  try {
    const slot = renderSlot(
      action,
      {},
      {
        composer: { scope: { kind: "new-thread", projectId: "proj_bb" } },
        sidebarThreads: { projects },
      },
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(slot.composer.selections).toEqual([]);

    setProjectScope(null);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    window.history.replaceState(null, "", "/");
    act(() => setProjectScope("proj_a"));
    await waitFor(() => {
      expect(slot.composer.selections).toEqual([{ projectId: "proj_a" }]);
    });
  } finally {
    window.history.replaceState(null, "", "/");
  }
});
