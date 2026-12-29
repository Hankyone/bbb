// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import { ContextMenu, ContextMenuContent } from "@bb/shared-ui/context-menu";
import { ExperimentalFileLinkMenu } from "./ExperimentalFileLinkMenu";

const openPathInFileTarget = vi.fn(async () => true);
let fileOpenTargets: WorkspaceOpenTarget[] = [];

vi.mock("@/hooks/useLiveFileOpenTargets", () => ({
  useLiveFileOpenTargets: () => ({
    root: { status: "available", hostId: "host_1", rootPath: "/repo" },
    fileOpenTargets,
    canOpenExternally: true,
    openPathInFileTarget,
  }),
}));

vi.mock("@/lib/plugin-slots", () => ({
  usePluginSlotKind: () => [],
}));

const capabilities = {
  openDirectory: true,
  openFile: true,
  openFileAtLine: true,
};

function target(
  id: WorkspaceOpenTarget["id"],
  label: string,
  kind: WorkspaceOpenTarget["kind"],
): WorkspaceOpenTarget {
  return { id, label, kind, capabilities };
}

function renderMenu() {
  render(
    <ContextMenu open>
      <ContextMenuContent>
        <ExperimentalFileLinkMenu
          intent={{
            target: {
              kind: "workspace",
              environmentId: "env_1",
              path: "reports/pitch.html",
            },
            location: null,
          }}
        />
      </ContextMenuContent>
    </ContextMenu>,
  );
  return screen.getByRole("menu");
}

afterEach(() => {
  cleanup();
  openPathInFileTarget.mockClear();
});

describe("ExperimentalFileLinkMenu", () => {
  it("shows the file manager at the top level and keeps apps under Open in", () => {
    fileOpenTargets = [
      target("cursor", "Cursor", "editor"),
      target("finder", "Finder", "file-manager"),
    ];
    const menu = renderMenu();
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toContain("Show in Finder");
    expect(items).toContain("Open in");
    expect(items.indexOf("Show in Finder")).toBeLessThan(
      items.indexOf("Open in"),
    );

    fireEvent.click(within(menu).getByText("Show in Finder"));
    expect(openPathInFileTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/repo/reports/pitch.html",
        targetId: "finder",
      }),
    );
  });

  it("drops the Open in submenu when the file manager is the only target", () => {
    fileOpenTargets = [target("finder", "Finder", "file-manager")];
    const items = within(renderMenu())
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toContain("Show in Finder");
    expect(items).not.toContain("Open in");
  });
});
