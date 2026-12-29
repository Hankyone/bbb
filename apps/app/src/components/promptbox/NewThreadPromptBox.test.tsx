// @vitest-environment jsdom

import { useEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Host } from "@bb/domain";
import { PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID } from "@bb/client-core";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SystemEnvironmentProvider,
  SystemMachineProvider,
} from "@bb/server-contract";
import { EnvironmentSlot } from "./NewThreadPromptBox";

const checkoutState = vi.hoisted(() => ({
  currentBranch: null as string | null,
  defaultBranch: null as string | null,
}));
vi.mock("@/components/plugin/usePluginBranchPickerState", () => ({
  usePluginCheckoutState: () => ({
    isGit: true,
    unborn: false,
    detached: false,
    dirty: false,
    operation: { kind: "none" },
    ...checkoutState,
  }),
}));

const host = makeHost({
  id: "host_test",
  name: "Local host",
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  checkoutState.currentBranch = null;
  checkoutState.defaultBranch = null;
});

describe("EnvironmentSlot", () => {
  const secondHost: Host = {
    ...host,
    id: "host_second",
    name: "Mac Studio",
  };

  const personalProvider: SystemEnvironmentProvider = {
    machineProviderId: null,
    id: "personal-workspace",
    displayName: "Personal folder",
    description: "Prepare a workspace for this thread.",
    icon: "Folder",
    logoUrl: null,
    pluginId: "environment-personal-workspace",
    acceptsEmptyInputs: true,
    machineAvailability: {},
    availability: null,
    requires: {
      projectCheckout: false,
      gitCheckout: false,
      gitRemote: false,
      projectless: true,
    },
    inputs: null,
  };

  const sandboxProvider: SystemEnvironmentProvider = {
    machineProviderId: null,
    id: "modal-sandbox",
    displayName: "Modal sandbox",
    description: "Prepare a workspace for this thread.",
    icon: "Cloud",
    logoUrl: null,
    pluginId: "environment-modal-sandbox",
    acceptsEmptyInputs: true,
    machineAvailability: {},
    availability: null,
    requires: {
      projectCheckout: false,
      gitCheckout: false,
      gitRemote: false,
      projectless: false,
    },
    inputs: null,
  };

  function makeEnvironment(overrides: {
    isLoading?: boolean;
    value?: string;
    providers?: readonly SystemEnvironmentProvider[];
    machineProviders?: readonly SystemMachineProvider[];
    onSelectProvider?: (
      provider: SystemEnvironmentProvider,
      hostId: string | null,
    ) => void;
  }) {
    return {
      value: overrides.value ?? "provider:personal-workspace",
      sources: [],
      host,
      isLocal: true,
      machines: {
        hosts: [host, secondHost],
        localDaemonHostId: host.id,
        primaryHostId: host.id,
      },
      isLoading: overrides.isLoading ?? false,
      providers: overrides.providers ?? [personalProvider],
      selectedProviderHostId: host.id,
      onSelectProvider: overrides.onSelectProvider ?? vi.fn(),
      machineProviders: overrides.machineProviders,
    };
  }

  function makeWorktree(value: string | null = null) {
    return {
      options: [
        {
          environmentId: "env_personal",
          branchName: null,
          name: "Scratch space",
          path: null,
          environmentProviderId: "personal-workspace",
          threads: [{ id: "thr_1", title: "Earlier personal thread" }],
        },
      ],
      value,
      onChange: vi.fn(),
      disabled: false,
    };
  }

  it("omits project-only providers from the projectless picker", () => {
    render(
      <EnvironmentSlot
        projectless
        environment={makeEnvironment({
          value: "provider:personal-workspace",
          providers: [personalProvider, sandboxProvider],
        })}
        worktree={makeWorktree()}
      />,
    );

    expect(screen.getByRole("button", { name: /^Machine/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Environment" })).toBeNull();
    expect(screen.queryByText("Modal sandbox")).toBeNull();
  });

  it("keeps an open environment menu mounted while project scope replays", () => {
    const projectProvider = {
      ...sandboxProvider,
      requires: {
        ...sandboxProvider.requires,
        projectless: false,
      },
    };
    const environment = makeEnvironment({
      value: "reuse:env_personal",
      providers: [personalProvider, projectProvider],
    });
    const queryClient = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentSlot
          projectless={false}
          environment={environment}
          worktree={makeWorktree("env_personal")}
        />
      </QueryClientProvider>,
    );
    const trigger = screen.getAllByRole("button", { name: "Environment" })[0];
    fireEvent.click(trigger!);
    expect(screen.getByRole("dialog", { name: "Environment" })).toBeTruthy();

    rerender(
      <QueryClientProvider client={queryClient}>
        <EnvironmentSlot
          projectless
          environment={environment}
          worktree={makeWorktree("env_personal")}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("dialog", { name: "Environment" })).toBeTruthy();
    expect(document.querySelector('button[aria-label="Environment"]')).toBe(
      trigger,
    );
  });

  it("keeps an open environment menu mounted while projectless options settle", () => {
    const loadingEnvironment = makeEnvironment({
      providers: [personalProvider],
      isLoading: true,
    });
    const queryClient = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentSlot
          projectless
          environment={loadingEnvironment}
          worktree={makeWorktree()}
        />
      </QueryClientProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Environment" });
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Environment" })).toBeTruthy();

    rerender(
      <QueryClientProvider client={queryClient}>
        <EnvironmentSlot
          projectless
          environment={{ ...loadingEnvironment, isLoading: false }}
          worktree={makeWorktree()}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("dialog", { name: "Environment" })).toBeTruthy();
    expect(document.querySelector('button[aria-label="Environment"]')).toBe(
      trigger,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Environment" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Machine/ })).toBeTruthy();
  });

  describe("machine switch", () => {
    const checkoutProvider: SystemEnvironmentProvider = {
      ...sandboxProvider,
      id: PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID,
      displayName: "Project checkout",
      pluginId: "environment-project-checkout",
    };

    function renderProjectSlot(
      overrides: {
        secondHost?: Host;
        onSelectHost?: (hostId: string) => void;
        inputsSlot?: ReactNode;
      } = {},
    ) {
      const otherHost = overrides.secondHost ?? secondHost;
      const onSelectHost = overrides.onSelectHost ?? vi.fn();
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EnvironmentSlot
            projectless={false}
            environmentProviderInputsSlot={overrides.inputsSlot}
            environment={{
              ...makeEnvironment({
                value: `provider:${checkoutProvider.id}`,
                providers: [{ ...checkoutProvider, inputs: {} }],
              }),
              machines: {
                hosts: [host, otherHost],
                localDaemonHostId: host.id,
                primaryHostId: host.id,
              },
              providersByHostId: new Map([
                [host.id, [checkoutProvider]],
                [otherHost.id, [checkoutProvider]],
              ]),
              onSelectHost,
            }}
            worktree={makeWorktree()}
          />
        </QueryClientProvider>,
      );
      return onSelectHost;
    }

    it("switches a project thread to the other machine in one click", () => {
      const onSelectHost = renderProjectSlot();

      fireEvent.click(
        screen.getByRole("button", { name: /^Machine: Local host/ }),
      );

      expect(onSelectHost).toHaveBeenCalledWith(secondHost.id);
    });

    it("keeps environment and branch behind the arrow until asked", () => {
      renderProjectSlot();

      expect(screen.queryByRole("button", { name: "Environment" })).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Show environment and branch" }),
      );
      expect(screen.getByRole("button", { name: "Environment" })).toBeTruthy();
    });

    it("keeps the branch control mounted while collapsed so it can report its default", () => {
      let mounts = 0;
      function BranchInputs() {
        useEffect(() => {
          mounts += 1;
        }, []);
        return <button type="button">Branch</button>;
      }
      renderProjectSlot({ inputsSlot: <BranchInputs /> });

      expect(mounts).toBe(1);
      expect(screen.queryByRole("button", { name: "Branch" })).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Show environment and branch" }),
      );
      expect(screen.getByRole("button", { name: "Branch" })).toBeTruthy();
      expect(mounts).toBe(1);
    });

    it("shows nothing about branches while the folder is on its main branch", () => {
      checkoutState.currentBranch = "main";
      checkoutState.defaultBranch = "main";
      renderProjectSlot();

      expect(screen.queryByTestId("off-main-branch")).toBeNull();
    });

    it("names the branch when the folder is on a different one", () => {
      checkoutState.currentBranch = "dev";
      checkoutState.defaultBranch = "main";
      renderProjectSlot();

      expect(screen.getByTestId("off-main-branch").textContent).toBe("dev");
      fireEvent.click(
        screen.getByRole("button", { name: "Show environment and branch" }),
      );
      expect(screen.queryByTestId("off-main-branch")).toBeNull();
    });

    it("won't switch to an offline machine", () => {
      const onSelectHost = renderProjectSlot({
        secondHost: { ...secondHost, status: "disconnected" },
      });

      const toggle = screen.getByRole("button", {
        name: /Mac Studio is offline/,
      });
      fireEvent.click(toggle);

      expect(toggle.getAttribute("aria-disabled")).toBe("true");
      expect(onSelectHost).not.toHaveBeenCalled();
    });

    it("switches a projectless thread's machine", () => {
      const onSelectProvider = vi.fn();
      render(
        <EnvironmentSlot
          projectless
          environment={makeEnvironment({ onSelectProvider })}
          worktree={makeWorktree()}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: /^Machine/ }));

      expect(onSelectProvider).toHaveBeenCalledWith(
        personalProvider,
        secondHost.id,
      );
    });
  });
});
