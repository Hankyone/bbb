import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  keepPdfPlace,
  registerDesktopPdfPlaceIpc,
  type PdfFrameNode,
} from "../src/desktop-pdf-place.js";

type Handler = (
  event: { sender: { id: number; mainFrame: PdfFrameNode } },
  payload: unknown,
) => Promise<void>;

const mock = vi.hoisted(() => ({
  handle: vi.fn<(channel: string, handler: Handler) => void>(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: mock.handle } }));

const VIEWER_URL =
  "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html";
const OLD = "blob:http://bb.test/old";
const NEW = "blob:http://bb.test/new";
const place = { fit: "none", left: -3, page: 6, top: -195.5, zoom: 1.5 };

function frame(
  url: string,
  parent: PdfFrameNode | null,
  run: (code: string) => unknown = () => null,
): PdfFrameNode {
  return {
    executeJavaScript: async (code) => run(code),
    framesInSubtree: [],
    parent,
    url,
  };
}

function windowWith(viewers: Record<string, (code: string) => unknown>) {
  const root = frame("http://bb.test/", null);
  const frames = Object.entries(viewers).map(([url, run]) =>
    frame(VIEWER_URL, frame(url, root), run),
  );
  return { ...root, framesInSubtree: [root, ...frames] };
}

beforeEach(() => vi.clearAllMocks());

describe("keeping the place in a PDF", () => {
  it("applies the old frame's place to the new frame once it is ready", async () => {
    const answers = [false, false, true];
    const restore = vi.fn((_code: string) => answers.shift());
    await keepPdfPlace(windowWith({ [OLD]: () => place, [NEW]: restore }), {
      fromUrl: OLD,
      toUrl: NEW,
    });
    expect(restore).toHaveBeenCalledTimes(3);
    expect(restore.mock.calls[0]?.[0]).toContain(JSON.stringify(place));
  });

  it("does not run a place the old frame did not report as plain numbers", async () => {
    const restore = vi.fn();
    await expect(
      keepPdfPlace(
        windowWith({
          [OLD]: () => ({ ...place, zoom: "1;alert(1)" }),
          [NEW]: restore,
        }),
        { fromUrl: OLD, toUrl: NEW },
      ),
    ).rejects.toThrow();
    expect(restore).not.toHaveBeenCalled();
  });

  it("leaves a PDF alone that is not framed at the given address", async () => {
    const restore = vi.fn();
    await keepPdfPlace(windowWith({ [NEW]: restore }), {
      fromUrl: OLD,
      toUrl: NEW,
    });
    expect(restore).not.toHaveBeenCalled();
  });

  it("answers bb windows only", async () => {
    registerDesktopPdfPlaceIpc(new Set([42]));
    const handler = mock.handle.mock.calls[0]?.[1];
    const mainFrame = windowWith({});
    const request = { fromUrl: OLD, toUrl: NEW };
    await expect(
      handler?.({ sender: { id: 7, mainFrame } }, request),
    ).rejects.toThrow("limited to bb windows");
    await expect(
      handler?.({ sender: { id: 42, mainFrame } }, request),
    ).resolves.toBeUndefined();
    await expect(
      handler?.(
        { sender: { id: 42, mainFrame } },
        { ...request, toUrl: "https://example.com" },
      ),
    ).rejects.toThrow();
  });
});
