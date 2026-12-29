// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type {
  PrivateBuildStatusResponse,
  PrivateDesktopBuild,
} from "@bb/server-contract";
import type { ProviderCliKey } from "@bb/host-daemon-contract";
import { BbHttpError } from "@bb/sdk/browser";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ProviderCliIssue } from "@/components/provider-cli/provider-cli-install";
import {
  clearTrackedPrivateBuildInstall,
  getTrackedPrivateBuildInstall,
} from "@/components/private-build/private-build-install-session";
import type {
  UpdateInventory,
  UpdateInventoryMachine,
} from "@/hooks/useUpdateInventory";
import { getSettingsTargetPath } from "@/lib/settings-sections";
import { sdk } from "@/lib/sdk";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { SidebarUpdatesMenu } from "./SidebarUpdatesMenu";

const useUpdateInventoryMock = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useUpdateInventory", () => ({
  useUpdateInventory: useUpdateInventoryMock,
}));
vi.mock("@/components/provider-cli/provider-cli-install", () => ({
  useProviderCliInstallRunner: () => ({ runningJobKey: null }),
}));
vi.mock("@/lib/sdk", () => ({
  sdk: {
    system: {
      installPrivateBuild: vi.fn(),
      privateBuild: vi.fn(),
      experimental_privateBuildUpdateDraft: vi.fn(),
    },
    providers: { list: vi.fn(async () => []) },
  },
}));
vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));

const NO_BUILD: PrivateBuildStatusResponse = {
  state: "none",
  version: null,
  builtAt: null,
  commit: null,
  baseCommit: null,
  changelog: [],
  updateProjectId: null,
  install: null,
  runningThreadCount: 0,
};

const SERVER_BUILD: PrivateBuildStatusResponse = {
  ...NO_BUILD,
  state: "ready",
  version: "0.46.0",
  builtAt: 1,
  changelog: ["Tidier footer"],
};

function desktopBuild(
  platform: PrivateDesktopBuild["platform"],
  hostId: string,
): PrivateDesktopBuild {
  return {
    hostId,
    hostName: platform === "macos" ? "Studio-Mac" : "Windows-PC",
    platform,
    state: "ready",
    version: "0.46.0",
    builtAt: 1,
    changelog: [],
  };
}

function providerIssue(
  provider: ProviderCliKey,
  displayName: string,
  installed = true,
): ProviderCliIssue {
  return {
    provider,
    status: {
      displayName,
      executableName: provider,
      executablePath: installed ? `/usr/local/bin/${provider}` : null,
      installed,
      installSource: installed ? "npmGlobal" : "notInstalled",
      currentVersion: installed ? "1.0.0" : null,
      latestVersion: "1.1.0",
      minimumSupportedVersion: null,
      npmPackageName: `@example/${provider}`,
      npmGlobalPackageVersion: installed ? "1.0.0" : null,
      installAction: null,
      needsUpdate: installed,
      versionUnsupported: false,
    },
    action: null,
    title: `${displayName} update available`,
    description: "1.0.0 -> 1.1.0",
    fingerprint: `${provider}:${installed ? "outdated" : "missing"}`,
  };
}

function machine(
  hostId: string,
  issues: ProviderCliIssue[],
): UpdateInventoryMachine {
  return {
    host: makeHost({ id: hostId, name: hostId }),
    isPrimary: true,
    providerStatus: null,
    statusPending: false,
    statusFetching: false,
    statusError: false,
    issues,
    canRetryDaemonUpdate: false,
  };
}

beforeEach(() => {
  vi.mocked(sdk.system.privateBuild).mockResolvedValue(NO_BUILD);
  vi.mocked(sdk.system.installPrivateBuild).mockResolvedValue({
    started: true,
  });
});

afterEach(() => {
  cleanup();
  clearTrackedPrivateBuildInstall();
  useUpdateInventoryMock.mockReset();
  vi.clearAllMocks();
});

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderMenu({
  build = NO_BUILD,
  inventory = {},
}: {
  build?: PrivateBuildStatusResponse;
  inventory?: Partial<UpdateInventory>;
} = {}) {
  vi.mocked(sdk.system.privateBuild).mockResolvedValue(build);
  useUpdateInventoryMock.mockReturnValue({
    isLoading: false,
    systemVersion: undefined,
    desktopInfo: null,
    appUpdateAvailable: false,
    desktopUpdateReady: false,
    machines: [],
    plugins: null,
    pluginAttentionCount: 0,
    actionableCount: 0,
    hasAttention: false,
    lastCheckedAt: null,
    ...inventory,
  });
  const { wrapper } = createQueryClientTestHarness();
  return render(
    <MemoryRouter>
      <SidebarUpdatesMenu />
      <LocationProbe />
    </MemoryRouter>,
    { wrapper },
  );
}

async function openMenu(chipName: string | RegExp) {
  fireEvent.click(await screen.findByRole("button", { name: chipName }));
  return screen.findByRole("dialog");
}

describe("SidebarUpdatesMenu", () => {
  it("collapses several pending updates into one chip that lists each with its own action", async () => {
    renderMenu({
      build: {
        ...SERVER_BUILD,
        desktop: [
          desktopBuild("macos", "host_mac"),
          desktopBuild("windows", "host_windows"),
        ],
      },
    });

    const chip = await screen.findByRole("button", {
      name: "3 updates available",
    });
    expect(chip.textContent).toBe("");
    expect(chip.querySelectorAll("[data-update-mark]")).toHaveLength(3);
    expect(screen.getAllByRole("button")).toHaveLength(1);

    const menu = await openMenu("3 updates available");
    expect(
      within(menu)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Install bb server 0.46.0",
      "Install Mac app 0.46.0",
      "Install Windows app 0.46.0",
    ]);
  });

  it("installs each desktop app on its own machine, once", async () => {
    renderMenu({
      build: {
        ...NO_BUILD,
        desktop: [
          desktopBuild("macos", "host_mac"),
          desktopBuild("windows", "host_windows"),
        ],
      },
    });
    const menu = await openMenu("2 updates available");

    fireEvent.click(
      within(menu).getByRole("button", { name: "Install Windows app 0.46.0" }),
    );
    await waitFor(() =>
      expect(sdk.system.installPrivateBuild).toHaveBeenCalledWith({
        installId: expect.any(String),
        hostId: "host_windows",
      }),
    );
    const windowsInstall = within(menu).getByRole<HTMLButtonElement>("button", {
      name: "Install Windows app 0.46.0",
    });
    await waitFor(() => expect(windowsInstall.textContent).toBe("Started"));
    expect(windowsInstall.disabled).toBe(true);
    expect(
      within(menu).getByRole<HTMLButtonElement>("button", {
        name: "Install Mac app 0.46.0",
      }).disabled,
    ).toBe(false);
  });

  it("greys the chip out and warns in the menu while threads are running", async () => {
    renderMenu({ build: { ...SERVER_BUILD, runningThreadCount: 2 } });

    const chip = await screen.findByRole("button", {
      name: "bb server 0.46.0 available",
    });
    expect(chip.dataset.busy).toBe("true");
    expect(chip.textContent).toBe("0.46.0");

    const menu = await openMenu("bb server 0.46.0 available");
    expect(menu.textContent).toContain(
      "2 threads are running. Installing restarts bb and stops them.",
    );
    expect(
      within(menu).getByRole<HTMLButtonElement>("button", {
        name: "Install bb server 0.46.0",
      }).disabled,
    ).toBe(false);
  });

  it("does not grey the chip out when another update can install without stopping threads", async () => {
    renderMenu({
      build: {
        ...SERVER_BUILD,
        runningThreadCount: 2,
        desktop: [desktopBuild("macos", "host_mac")],
      },
    });
    const chip = await screen.findByRole("button", {
      name: "2 updates available",
    });
    expect(chip.dataset.busy).toBeUndefined();
  });

  it("hands the server install to the update screen under the id it sends to the server", async () => {
    vi.mocked(sdk.system.installPrivateBuild).mockReturnValue(
      new Promise(() => {}),
    );
    renderMenu({ build: SERVER_BUILD });
    const menu = await openMenu("bb server 0.46.0 available");
    fireEvent.click(
      within(menu).getByRole("button", { name: "Install bb server 0.46.0" }),
    );

    await waitFor(() =>
      expect(sdk.system.installPrivateBuild).toHaveBeenCalledTimes(1),
    );
    const tracked = getTrackedPrivateBuildInstall();
    expect(tracked).toMatchObject({ version: "0.46.0" });
    expect(sdk.system.installPrivateBuild).toHaveBeenCalledWith({
      installId: tracked?.id,
    });
  });

  it("stops following the server install and shows why when the server refuses it", async () => {
    vi.mocked(sdk.system.installPrivateBuild).mockRejectedValue(
      new BbHttpError({
        status: 409,
        code: "private_build_not_ready",
        message: "The staged update is missing.",
        body: { error: "The staged update is missing." },
      }),
    );
    renderMenu({ build: SERVER_BUILD });
    const menu = await openMenu("bb server 0.46.0 available");
    fireEvent.click(
      within(menu).getByRole("button", { name: "Install bb server 0.46.0" }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Could not start update",
        expect.objectContaining({
          description: "The staged update is missing.",
        }),
      ),
    );
    expect(getTrackedPrivateBuildInstall()).toBeNull();
  });

  it("keeps following the server install when the connection drops before the server answers", async () => {
    vi.mocked(sdk.system.installPrivateBuild).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    renderMenu({ build: SERVER_BUILD });
    const menu = await openMenu("bb server 0.46.0 available");
    fireEvent.click(
      within(menu).getByRole("button", { name: "Install bb server 0.46.0" }),
    );

    await waitFor(() =>
      expect(sdk.system.installPrivateBuild).toHaveBeenCalledTimes(1),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(getTrackedPrivateBuildInstall()).not.toBeNull();
  });

  it("drops the public release once the server already runs it", async () => {
    renderMenu({
      inventory: {
        appUpdateAvailable: true,
        desktopInfo: {
          latestVersion: "0.46.0",
        } as UpdateInventory["desktopInfo"],
        systemVersion: {
          currentVersion: "0.46.0",
          latestVersion: "0.46.0",
        } as UpdateInventory["systemVersion"],
      },
    });
    await waitFor(() => expect(sdk.system.privateBuild).toHaveBeenCalled());
    expect(screen.queryByTestId("sidebar-updates-chip")).toBeNull();
  });

  it("lists each stale agent CLI once and ignores CLIs that are not installed", async () => {
    renderMenu({
      inventory: {
        machines: [
          machine("host-1", [
            providerIssue("claude-code", "Claude Code"),
            providerIssue("opencode", "OpenCode", false),
          ]),
          machine("host-2", [
            providerIssue("claude-code", "Claude Code"),
            providerIssue("codex", "Codex"),
          ]),
        ],
      },
    });
    const chip = await screen.findByRole("link", {
      name: "Claude Code and Codex updates available",
    });
    expect(chip.textContent).toBe("");
    expect(chip.querySelectorAll("[data-update-mark]")).toHaveLength(2);
  });

  it("opens the Updates page straight from the chip when nothing can install from the menu", async () => {
    const plugin = makePluginShellSummary({ id: "notes", name: "notes" });
    renderMenu({
      inventory: {
        machines: [machine("host-1", [providerIssue("codex", "Codex")])],
        plugins: {
          trackedCount: 1,
          items: [{ kind: "update", plugin, version: "1.1.0" }],
        },
      },
    });
    const chip = await screen.findByRole("link", {
      name: "2 updates available",
    });
    fireEvent.click(chip);
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        getSettingsTargetPath({ section: "updates" }),
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the menu when an agent CLI update sits next to an installable build", async () => {
    renderMenu({
      build: SERVER_BUILD,
      inventory: {
        machines: [machine("host-1", [providerIssue("codex", "Codex")])],
      },
    });
    const menu = await openMenu("2 updates available");
    expect(
      within(menu).getByRole("link", { name: "Open Codex update" }),
    ).toBeTruthy();
    expect(
      within(menu).getByRole("button", { name: "Install bb server 0.46.0" }),
    ).toBeTruthy();
  });

  it("lists plugin updates but not blocked plugin candidates", async () => {
    const plugin = (id: string) => makePluginShellSummary({ id, name: id });
    renderMenu({
      inventory: {
        plugins: {
          trackedCount: 3,
          items: [
            { kind: "update", plugin: plugin("notes"), version: "1.1.0" },
            { kind: "update", plugin: plugin("linear"), version: "1.2.0" },
            {
              kind: "blocked",
              plugin: plugin("legacy"),
              version: "2.0.0",
              reasons: ["Needs a newer bb"],
            },
          ],
        },
      },
    });
    const chip = await screen.findByRole("link", {
      name: "2 plugin updates available",
    });
    expect(chip.textContent).toBe("2 plugins");
  });

  it("renders nothing when no update is pending", async () => {
    renderMenu({
      inventory: {
        machines: [machine("host-1", [providerIssue("codex", "Codex", false)])],
      },
    });
    await waitFor(() => expect(sdk.system.privateBuild).toHaveBeenCalled());
    expect(screen.queryByTestId("sidebar-updates-chip")).toBeNull();
  });
});
