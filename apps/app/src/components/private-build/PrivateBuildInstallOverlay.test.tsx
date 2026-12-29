// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  PrivateBuildInstall,
  PrivateBuildStatusResponse,
} from "@bb/server-contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { PrivateBuildInstallOverlay } from "./PrivateBuildInstallOverlay";
import {
  clearTrackedPrivateBuildInstall,
  getTrackedPrivateBuildInstall,
  trackPrivateBuildInstall,
} from "./private-build-install-session";

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/sdk", () => ({
  sdk: { system: { privateBuild: vi.fn() } },
}));

const server = vi.hoisted(() => ({
  reachable: true,
  install: null as PrivateBuildInstall | null,
}));

const clients: QueryClient[] = [];
const reload = vi.fn();

function statusResponse(): PrivateBuildStatusResponse {
  return {
    state: "none",
    version: null,
    builtAt: null,
    commit: null,
    baseCommit: null,
    changelog: [],
    updateProjectId: null,
    install: server.install,
    runningThreadCount: 0,
  };
}

function setPhase(
  phase: PrivateBuildInstall["phase"],
  message: string | null = null,
  id = "install-1",
) {
  server.reachable = true;
  server.install = {
    id,
    version: "0.46.0",
    phase,
    startedAt: 1,
    updatedAt: 2,
    message,
  };
}

beforeEach(() => {
  server.reachable = true;
  server.install = null;
  vi.mocked(sdk.system.privateBuild).mockImplementation(async () => {
    if (!server.reachable) throw new TypeError("Failed to fetch");
    return statusResponse();
  });
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  clearTrackedPrivateBuildInstall();
  localStorage.clear();
  vi.resetAllMocks();
});

function mountOverlay(patienceMs?: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <PrivateBuildInstallOverlay
        reloadPage={reload}
        pollIntervalMs={5}
        {...(patienceMs === undefined ? {} : { patienceMs })}
      />
    </QueryClientProvider>,
  );
}

function stepStatus(step: string): string | null {
  return (
    document
      .querySelector(`[data-step="${step}"]`)
      ?.getAttribute("data-status") ?? null
  );
}

it("covers the app through the restart and reloads once when the installer is done", async () => {
  trackPrivateBuildInstall({
    id: "install-1",
    version: "0.46.0",
    startedAt: Date.now(),
  });
  setPhase("starting");
  mountOverlay();

  expect((await screen.findByRole("status")).textContent).toBe(
    "Preparing the update. bb restarts in a few seconds.",
  );
  await waitFor(() => expect(sdk.system.privateBuild).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).toBeNull();

  setPhase("stopping");
  expect(
    await screen.findByRole("dialog", { name: "Updating bb to 0.46.0" }),
  ).toBeDefined();
  await waitFor(() => expect(stepStatus("stop")).toBe("running"));

  server.reachable = false;
  await waitFor(() => expect(stepStatus("restart")).toBe("running"));
  expect(stepStatus("stop")).toBe("done");
  expect(screen.getByText(/^The server is restarting \(0s\)/u)).toBeDefined();

  setPhase("plugins");
  await waitFor(() => expect(stepStatus("plugins")).toBe("running"));
  expect(reload).not.toHaveBeenCalled();

  setPhase("finishing");
  await waitFor(() => expect(stepStatus("finish")).toBe("running"));
  expect(reload).not.toHaveBeenCalled();

  setPhase("done");
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(getTrackedPrivateBuildInstall()).toBeNull();
  expect(screen.getByText("Everything is ready. Reloading bb…")).toBeDefined();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(reload).toHaveBeenCalledTimes(1);
});

it("explains a failed install and reloads only when asked", async () => {
  trackPrivateBuildInstall({
    id: "install-1",
    version: "0.46.0",
    startedAt: Date.now(),
  });
  setPhase(
    "failed",
    "Plugins did not start. bb is running the previous version again.",
  );
  mountOverlay();

  expect(
    await screen.findByText(
      "Plugins did not start. bb is running the previous version again.",
    ),
  ).toBeDefined();
  expect(
    screen.getByRole("dialog", { name: "The update didn't install" }),
  ).toBeDefined();
  expect(reload).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Reload bb" }));
  expect(reload).toHaveBeenCalledTimes(1);
  expect(getTrackedPrivateBuildInstall()).toBeNull();

  cleanup();
  mountOverlay();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(toast.error).not.toHaveBeenCalled();
});

it("tells a window that was not following a failed install about it once", async () => {
  const message = "bb is running the previous version again.";
  setPhase("failed", message, "install-before-the-power-cut");
  mountOverlay();
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "The update didn't install",
      expect.objectContaining({ description: message }),
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();

  cleanup();
  mountOverlay();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(toast.error).toHaveBeenCalledTimes(1);
});

it("takes over an install another window started", async () => {
  setPhase("plugins", null, "install-from-phone");
  mountOverlay();

  await screen.findByRole("dialog", { name: "Updating bb to 0.46.0" });
  expect(getTrackedPrivateBuildInstall()?.id).toBe("install-from-phone");

  setPhase("done", null, "install-from-phone");
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
});

it("stays out of the way after an install it was not following has finished", async () => {
  setPhase("done", null, "earlier-install");
  mountOverlay();

  await waitFor(() => expect(sdk.system.privateBuild).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(reload).not.toHaveBeenCalled();
});

it("ignores progress from a different install than the one it follows", async () => {
  trackPrivateBuildInstall({
    id: "install-1",
    version: "0.46.0",
    startedAt: Date.now(),
  });
  setPhase("done", null, "earlier-install");
  mountOverlay();

  await screen.findByRole("status");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(reload).not.toHaveBeenCalled();
});

it("offers a way out when the installer stops reporting", async () => {
  trackPrivateBuildInstall({
    id: "install-1",
    version: "0.46.0",
    startedAt: Date.now() - 60_000,
  });
  server.reachable = false;
  mountOverlay(30_000);

  expect(
    await screen.findByText(
      "This is taking longer than usual. You can keep waiting or reload bb.",
    ),
  ).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Reload bb" }));
  expect(reload).toHaveBeenCalledTimes(1);
});
