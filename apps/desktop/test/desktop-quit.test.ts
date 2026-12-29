import { describe, expect, it, vi } from "vitest";
import {
  createDesktopQuitController,
  formatDesktopQuitPrompt,
  readDesktopQuitRisk,
  type DesktopQuitRisk,
} from "../src/desktop-quit.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup() {
  const deps = {
    readRisk: vi.fn(async (): Promise<DesktopQuitRisk | null> => ({
      kind: "agents",
      count: 2,
    })),
    confirm: vi.fn(async (_risk: DesktopQuitRisk) => ({
      quit: false,
      dontAskAgain: false,
    })),
    disableConfirmation: vi.fn(async () => {}),
    finishQuit: vi.fn(async () => {}),
    quitApplication: vi.fn(),
    requestQuit: vi.fn(),
    onError: vi.fn(),
  };
  const controller = createDesktopQuitController(deps);
  deps.requestQuit.mockImplementation(() =>
    controller.beforeQuit({ preventDefault() {} }),
  );
  const request = () => {
    const event = { preventDefault: vi.fn() };
    controller.beforeQuit(event);
    return event;
  };
  return { deps, controller, request };
}

async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("desktop quit confirmation", () => {
  it.each(["win32", "linux"] as const)(
    "keeps the last %s window open on Cancel and releases it after confirmed teardown",
    async (platform) => {
      const { deps, controller } = setup();
      expect(controller.shouldCloseWindow(platform, true)).toBe(false);
      await settle();
      expect(deps.confirm).toHaveBeenCalledWith({ kind: "agents", count: 2 });
      expect(deps.finishQuit).not.toHaveBeenCalled();
      deps.confirm.mockResolvedValue({ quit: true, dontAskAgain: false });
      expect(controller.shouldCloseWindow(platform, true)).toBe(false);
      await settle();
      expect(controller.shouldCloseWindow(platform, true)).toBe(true);
      expect(deps.finishQuit).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["darwin", true],
    ["win32", false],
    ["linux", false],
  ] as const)(
    "allows %s window close (last=%s) without quitting",
    async (platform, last) => {
      const { deps, controller } = setup();
      expect(controller.shouldCloseWindow(platform, last)).toBe(true);
      await settle();
      expect(deps.requestQuit).not.toHaveBeenCalled();
      expect(deps.confirm).not.toHaveBeenCalled();
    },
  );

  it("Cancel preserves runtime and permits a later quit request", async () => {
    const { deps, request } = setup();
    expect(request().preventDefault).toHaveBeenCalledOnce();
    await settle();
    expect(deps.confirm).toHaveBeenCalledWith({ kind: "agents", count: 2 });
    expect(deps.finishQuit).not.toHaveBeenCalled();
    expect(deps.quitApplication).not.toHaveBeenCalled();
    deps.confirm.mockResolvedValue({ quit: true, dontAskAgain: false });
    request();
    await settle();
    expect(deps.finishQuit).toHaveBeenCalledOnce();
    expect(deps.quitApplication).toHaveBeenCalledOnce();
    expect(request().preventDefault).not.toHaveBeenCalled();
  });

  it("coalesces repeated quits during both confirmation and runtime teardown", async () => {
    const { deps, request } = setup();
    const decision = deferred<{ quit: boolean; dontAskAgain: boolean }>();
    const stopped = deferred<void>();
    deps.confirm.mockReturnValue(decision.promise);
    deps.finishQuit.mockReturnValue(stopped.promise);
    request();
    request();
    await settle();
    expect(deps.confirm).toHaveBeenCalledOnce();
    decision.resolve({ quit: true, dontAskAgain: true });
    await settle();
    expect(deps.disableConfirmation).toHaveBeenCalledOnce();
    expect(request().preventDefault).toHaveBeenCalledOnce();
    expect(deps.quitApplication).not.toHaveBeenCalled();
    stopped.resolve();
    await settle();
    expect(deps.finishQuit).toHaveBeenCalledOnce();
    expect(deps.quitApplication).toHaveBeenCalledOnce();
  });

  it("does not persist Don't ask again when cancelling", async () => {
    const { deps, request } = setup();
    deps.confirm.mockResolvedValue({ quit: false, dontAskAgain: true });
    request();
    await settle();
    expect(deps.disableConfirmation).not.toHaveBeenCalled();
    expect(deps.finishQuit).not.toHaveBeenCalled();
  });

  it("quits without prompting when nothing would stop", async () => {
    const { deps, request } = setup();
    deps.readRisk.mockResolvedValue(null);
    request();
    await settle();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.finishQuit).toHaveBeenCalledOnce();
  });

  it("asks conservatively when the server is unavailable", async () => {
    const { deps, request } = setup();
    deps.readRisk.mockRejectedValue(new Error("offline"));
    request();
    await settle();
    expect(deps.confirm).toHaveBeenCalledWith({
      kind: "agents",
      count: null,
    });
    expect(deps.finishQuit).not.toHaveBeenCalled();
  });

  it.each(["lookup", "dialog"])(
    "system shutdown or update supersedes a pending %s",
    async (pending) => {
      const { deps, controller, request } = setup();
      const risk = deferred<DesktopQuitRisk | null>();
      const decision = deferred<{ quit: boolean; dontAskAgain: boolean }>();
      if (pending === "lookup") deps.readRisk.mockReturnValue(risk.promise);
      else deps.confirm.mockReturnValue(decision.promise);
      request();
      await settle();
      controller.bypassConfirmation();
      request();
      await settle();
      expect(deps.finishQuit).toHaveBeenCalledOnce();
      expect(deps.quitApplication).toHaveBeenCalledOnce();
      risk.resolve({ kind: "agents", count: 2 });
      decision.resolve({ quit: true, dontAskAgain: true });
      await settle();
      expect(deps.finishQuit).toHaveBeenCalledOnce();
      expect(deps.disableConfirmation).not.toHaveBeenCalled();
    },
  );

  it("restores the guard after a failed updater restart", async () => {
    const { deps, controller, request } = setup();
    controller.bypassConfirmation();
    controller.restoreConfirmation();
    request();
    await settle();
    expect(deps.confirm).toHaveBeenCalledOnce();
    expect(deps.finishQuit).not.toHaveBeenCalled();
  });

  it("finishes quitting if preference persistence or runtime teardown fails", async () => {
    const { deps, request } = setup();
    deps.confirm.mockResolvedValue({ quit: true, dontAskAgain: true });
    deps.disableConfirmation.mockRejectedValue(new Error("write failed"));
    deps.finishQuit.mockRejectedValue(new Error("stop failed"));
    request();
    await settle();
    expect(deps.quitApplication).toHaveBeenCalledOnce();
    expect(deps.onError).toHaveBeenCalledTimes(2);
  });
});

function respond(status: number, body: unknown) {
  return vi.fn(async (_url: string) => Response.json(body, { status }));
}

const serverMoved = {
  code: "server_moved",
  message: "This bb server moved to Studio desktop.",
  details: {
    serverUrl: "https://studio.example",
    toHostName: "Studio desktop",
    movedAt: 1,
  },
};

function readRisk(
  fetchImpl: (url: string) => Promise<Response>,
  service: string | null = null,
) {
  return readDesktopQuitRisk({
    fetchImpl,
    findMachineService: async () => service,
    serverUrl: "http://127.0.0.1:38886",
  });
}

describe("what quitting the desktop app would stop", () => {
  it.each([
    [{ confirmDesktopQuit: true, runningAgentCount: 0 }, null],
    [{ confirmDesktopQuit: false, runningAgentCount: 3 }, null],
    [
      { confirmDesktopQuit: true, runningAgentCount: 3 },
      { kind: "agents", count: 3 },
    ],
  ])("reads %j from a server that runs here", async (status, expected) => {
    const fetchImpl = respond(200, status);
    await expect(readRisk(fetchImpl)).resolves.toEqual(expected);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      "http://127.0.0.1:38886/api/v1/system/quit-status",
    );
  });

  it("stops nothing once the server moved and a background service runs this computer", async () => {
    await expect(
      readRisk(respond(410, serverMoved), "/LaunchAgents/bb.plist"),
    ).resolves.toBeNull();
  });

  it("disconnects this computer when the server moved and only the app connects it", async () => {
    await expect(readRisk(respond(410, serverMoved))).resolves.toEqual({
      kind: "connection",
      toHostName: "Studio desktop",
    });
  });

  it.each([
    ["a server error", respond(500, { code: "internal_error" })],
    ["another 410 answer", respond(410, { code: "gone" })],
    [
      "no answer",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])(
    "fails on %s instead of assuming it is safe",
    async (_label, fetchImpl) => {
      await expect(readRisk(fetchImpl, "/bb.plist")).rejects.toThrow();
    },
  );

  it("says what stops, and offers Don't ask again only where it can be saved", () => {
    expect(
      formatDesktopQuitPrompt(
        { kind: "connection", toHostName: "Studio desktop" },
        "darwin",
      ),
    ).toEqual({
      canDisable: false,
      detail: "Quitting bb disconnects it and stops any agents working on it.",
      message:
        "This Mac stays connected to Studio desktop only while bb is open",
    });
    expect(
      formatDesktopQuitPrompt({ kind: "agents", count: 1 }, "win32"),
    ).toEqual({
      canDisable: true,
      detail: "Quitting bb stops it.",
      message: "1 agent is working on this computer's bb server",
    });
    expect(
      formatDesktopQuitPrompt({ kind: "agents", count: null }, "darwin"),
    ).toMatchObject({
      canDisable: true,
      message: "Agents may be working on this Mac's bb server",
    });
  });
});
