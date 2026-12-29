import { describe, expect, it } from "vitest";
import type { ProjectSource } from "@bb/domain";
import {
  CheckoutStateRegistry,
  rankProjectHosts,
  type CheckoutState,
} from "./project-host-ranking.js";

function source(hostId: string, isDefault = false): ProjectSource {
  return {
    id: `src-${hostId}`,
    projectId: "proj-1",
    type: "local_path",
    hostId,
    path: `/work/${hostId}`,
    isDefault,
    createdAt: 1,
    updatedAt: 1,
  };
}

function rank({
  activity = {},
  primaryHostId = null,
  sources,
  states = {},
}: {
  activity?: Record<string, number>;
  primaryHostId?: string | null;
  sources: ProjectSource[];
  states?: Record<string, CheckoutState>;
}) {
  const checkoutStates = new CheckoutStateRegistry();
  checkoutStates.replaceForOwner(
    "board",
    Object.entries(states).map(([hostId, state]) => ({
      hostId,
      path: `/work/${hostId}`,
      ...state,
    })),
  );
  return rankProjectHosts({
    checkoutStates,
    lastStartedAtByHostId: new Map(Object.entries(activity)),
    primaryHostId,
    sources,
  });
}

const current = { ahead: 0, behind: 0, dirty: 0 };

describe("rankProjectHosts", () => {
  it("puts a copy that is behind its upstream last, even with the newest threads", () => {
    expect(
      rank({
        sources: [source("mac", true), source("windows")],
        states: { mac: { ...current, behind: 206 }, windows: current },
        activity: { mac: 2_000, windows: 1_000 },
      }),
    ).toEqual([
      { hostId: "windows", behind: false },
      { hostId: "mac", behind: true },
    ]);
  });

  it("starts on the machine where a thread last started, ahead of a copy with newer local work", () => {
    expect(
      rank({
        sources: [source("mac", true), source("windows"), source("wsl")],
        states: { mac: current, windows: { ...current, dirty: 3 } },
        activity: { mac: 3_000, wsl: 4_000 },
      }).map((host) => host.hostId),
    ).toEqual(["wsl", "mac", "windows"]);
  });

  it("without threads, prefers unpushed commits or local changes, then a clean copy, then an uninspected one", () => {
    expect(
      rank({
        sources: [source("mac", true), source("windows"), source("wsl")],
        states: { mac: current, wsl: { ...current, ahead: 1 } },
      }).map((host) => host.hostId),
    ).toEqual(["wsl", "mac", "windows"]);
  });

  it("breaks remaining ties by the default source, then the server machine", () => {
    const sources = [source("wsl"), source("windows"), source("mac", true)];
    expect(
      rank({
        sources,
        states: { mac: current, windows: current, wsl: current },
        activity: { windows: 5_000, mac: 1_000 },
        primaryHostId: "windows",
      }).map((host) => host.hostId),
    ).toEqual(["windows", "mac", "wsl"]);
    expect(
      rank({ sources, primaryHostId: "windows" }).map((host) => host.hostId),
    ).toEqual(["mac", "windows", "wsl"]);
  });

  it("matches states to the exact folder and forgets a cleared plugin's states", () => {
    const checkoutStates = new CheckoutStateRegistry();
    checkoutStates.replaceForOwner("board", [
      { hostId: "mac", path: "/work/other", ...current, behind: 4 },
      { hostId: "mac", path: "/work/mac", ...current, behind: 2 },
    ]);
    const args = {
      checkoutStates,
      lastStartedAtByHostId: new Map<string, number>(),
      primaryHostId: null,
      sources: [source("mac", true), source("windows")],
    };
    expect(rankProjectHosts(args)).toEqual([
      { hostId: "windows", behind: false },
      { hostId: "mac", behind: true },
    ]);
    checkoutStates.clearOwner("board");
    expect(rankProjectHosts(args)).toEqual([
      { hostId: "mac", behind: false },
      { hostId: "windows", behind: false },
    ]);
  });
});
