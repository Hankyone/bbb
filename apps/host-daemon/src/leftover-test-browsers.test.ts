import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLeftoverTestBrowserCloser,
  findOrphanedTestBrowsers,
  parseConnectedPids,
  removeProfile,
  type BrowserProcess,
} from "./leftover-test-browsers.js";

const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp";
const MINUTE = 60_000;

function browser(overrides: Partial<BrowserProcess> = {}): BrowserProcess {
  return {
    pid: 10,
    startedAt: 1_000,
    parentStartedAt: null,
    command: `"C:\\Chrome\\chrome.exe" --headless=new --remote-debugging-port=9377 --user-data-dir="${TEMP}\\cdp-36C3j4" about:blank`,
    ...overrides,
  };
}

describe("findOrphanedTestBrowsers", () => {
  const found = (overrides: Partial<BrowserProcess>) =>
    findOrphanedTestBrowsers([browser(overrides)], TEMP).length === 1;

  it("finds a hidden browser whose starter is gone, however its folder is quoted", () => {
    expect(findOrphanedTestBrowsers([browser()], TEMP)).toEqual([
      { pid: 10, startedAt: 1_000, profilePath: `${TEMP}\\cdp-36C3j4` },
    ]);
    expect(
      found({
        command: `chrome.exe --headless "--user-data-dir=${TEMP}\\my run"`,
      }),
    ).toBe(true);
    expect(
      found({
        command: `chrome.exe --user-data-dir=${TEMP.toLowerCase()}\\mix\\a --headless`,
      }),
    ).toBe(true);
  });

  it("treats a parent id that was reused by a newer program as gone", () => {
    expect(found({ parentStartedAt: 2_000 })).toBe(true);
    expect(found({ parentStartedAt: 500 })).toBe(false);
  });

  it.each([
    ["visible", `chrome.exe --user-data-dir="${TEMP}\\a"`],
    ["the user's own", "chrome.exe --headless=new"],
    [
      "outside the temporary folder",
      'chrome.exe --headless --user-data-dir="C:\\Users\\me\\profile"',
    ],
    [
      "in a folder that only starts like it",
      `chrome.exe --headless --user-data-dir="${TEMP}2\\a"`,
    ],
    [
      "using the temporary folder itself",
      `chrome.exe --headless --user-data-dir="${TEMP}"`,
    ],
    [
      "a helper of another browser",
      `chrome.exe --type=renderer --headless --user-data-dir="${TEMP}\\a"`,
    ],
  ])("leaves a browser alone when it is %s", (_name, command) => {
    expect(found({ command })).toBe(false);
  });
});

it("reads which browsers have someone connected to their control port", () => {
  expect(
    parseConnectedPids(
      [
        "  Proto  Local Address          Foreign Address        State           PID",
        "  TCP    127.0.0.1:9377         0.0.0.0:0              LISTENING       10",
        "  TCP    127.0.0.1:9377         127.0.0.1:50100        ESTABLISHED     10",
        "  TCP    127.0.0.1:50100        127.0.0.1:9377         ESTABLISHED     77",
        "  TCP    127.0.0.1:9378         0.0.0.0:0              LISTENING       11",
        "  TCP    192.168.1.5:50200      1.2.3.4:443            ESTABLISHED     11",
      ].join("\r\n"),
    ),
  ).toEqual(new Set([10]));
});

describe("createLeftoverTestBrowserCloser", () => {
  function setup() {
    let now = 0;
    const system = {
      tempRoot: async () => TEMP,
      listBrowsers: vi.fn(async () => [browser()]),
      listConnectedPids: vi.fn(async () => new Set<number>()),
      terminate: vi.fn(async (_pid: number) => true),
      removeProfile: vi.fn(async () => {}),
    };
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const closer = createLeftoverTestBrowserCloser({
      logger,
      nowMs: () => now,
      system,
    });
    return {
      system,
      logger,
      scanAt: async (minutes: number) => {
        now = minutes * MINUTE;
        await closer.scan();
      },
    };
  }

  it("closes a browser only after 45 minutes without anyone using it", async () => {
    const { system, scanAt } = setup();
    for (const minutes of [0, 15, 30]) await scanAt(minutes);
    expect(system.terminate).not.toHaveBeenCalled();
    await scanAt(45);
    expect(system.terminate).toHaveBeenCalledExactlyOnceWith(10);
    expect(system.removeProfile).toHaveBeenCalledOnce();
  });

  it("starts counting again when someone connects", async () => {
    const { system, scanAt } = setup();
    await scanAt(0);
    system.listConnectedPids.mockResolvedValueOnce(new Set([10]));
    for (const minutes of [30, 45, 60, 75]) await scanAt(minutes);
    expect(system.terminate).not.toHaveBeenCalled();
    await scanAt(90);
    expect(system.terminate).toHaveBeenCalledOnce();
  });

  it("starts counting again for a new browser with a reused id", async () => {
    const { system, scanAt } = setup();
    await scanAt(0);
    system.listBrowsers.mockResolvedValue([browser({ startedAt: 9_000 })]);
    await scanAt(45);
    expect(system.terminate).not.toHaveBeenCalled();
  });

  it("keeps the folder and tries again when a browser does not close", async () => {
    const { system, scanAt } = setup();
    system.terminate.mockResolvedValueOnce(false);
    await scanAt(0);
    await scanAt(45);
    expect(system.removeProfile).not.toHaveBeenCalled();
    await scanAt(60);
    expect(system.removeProfile).toHaveBeenCalledOnce();
  });

  it("does not check connections when there is nothing to close", async () => {
    const { system, scanAt } = setup();
    system.listBrowsers.mockResolvedValue([]);
    await scanAt(0);
    expect(system.listConnectedPids).not.toHaveBeenCalled();
  });
});

describe("removeProfile", () => {
  const folders: string[] = [];
  afterEach(async () => {
    for (const folder of folders.splice(0))
      await rm(folder, { recursive: true, force: true });
  });

  it("deletes a folder made for the browser and keeps an older one", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bb-leftover-"));
    folders.push(root);
    const profilePath = path.join(root, "profile");
    await mkdir(path.join(profilePath, "Default"), { recursive: true });
    const { birthtimeMs } = await stat(profilePath);

    await removeProfile({
      pid: 1,
      startedAt: birthtimeMs + 10 * MINUTE,
      profilePath,
    });
    expect((await stat(profilePath)).isDirectory()).toBe(true);

    await removeProfile({ pid: 1, startedAt: birthtimeMs + 500, profilePath });
    await expect(stat(profilePath)).rejects.toThrow("ENOENT");
  });
});
