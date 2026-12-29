// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mountCopyThreadReference,
  threadReference,
} from "./copyThreadReference";

const flushDom = async () => {
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
};

function threadRow(threadId: string): HTMLElement {
  const row = document.createElement("a");
  row.setAttribute("data-sidebar-thread-id", threadId);
  document.body.append(row);
  return row;
}

function threadMenu({
  nested = false,
}: { nested?: boolean } = {}): HTMLElement {
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  menu.setAttribute("data-radix-context-menu-content", "");
  menu.setAttribute("aria-label", "Thread actions");
  const open = document.createElement("div");
  open.setAttribute("data-radix-context-menu-item", "");
  open.textContent = "Open in split";
  menu.append(open);

  if (nested) {
    const portal = document.createElement("div");
    portal.append(menu);
    document.body.append(portal);
  } else {
    document.body.append(menu);
  }

  return menu;
}

describe("threadReference", () => {
  it("keeps the confirmed bb thread protocol", () => {
    expect(threadReference("thr_123")).toBe("bb://thread/thr_123");
  });
});

describe("mountCopyThreadReference", () => {
  const writeText = vi.fn(() => Promise.resolve());
  const fetchRpc = vi.fn(
    async () =>
      ({
        ok: true,
        json: async () => ({
          ok: true,
          result: { ok: true, error: null },
        }),
      }) as Response,
  );

  beforeEach(() => {
    writeText.mockClear();
    fetchRpc.mockClear();
    vi.stubGlobal("fetch", fetchRpc);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.head.querySelector("#t3-copy-thread-reference")?.remove();
    document.body.replaceChildren();
  });

  it("adds one working copy action to a nested classic menu", async () => {
    const controller = new AbortController();
    mountCopyThreadReference({
      pluginId: "t3sidebar",
      signal: controller.signal,
    });
    const row = threadRow("thr_classic");

    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    const menu = threadMenu({ nested: true });
    await flushDom();

    const item = menu.querySelector<HTMLElement>("[data-t3-copy-ref]");
    expect(item?.textContent).toBe("Copy thread reference");
    expect(item?.previousElementSibling?.textContent).toBe("Open in Finder");
    expect(item?.querySelector("svg")?.dataset.icon).toBe("CopyLink");

    const finder = menu.querySelector<HTMLElement>("[data-t3-open-finder]");
    expect(finder?.previousElementSibling?.textContent).toBe("Open in split");
    expect(finder?.querySelector("svg")?.dataset.icon).toBe("FolderOpen");
    finder?.click();
    await flushDom();
    expect(fetchRpc).toHaveBeenCalledWith(
      "/api/v1/plugins/t3sidebar/rpc/openThreadInFinder",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ threadId: "thr_classic" }),
      }),
    );

    item?.click();
    expect(writeText).toHaveBeenCalledWith("bb://thread/thr_classic");
    expect(menu.querySelectorAll("[data-t3-copy-ref]")).toHaveLength(1);

    controller.abort();
    expect(document.querySelector("[data-t3-copy-ref]")).toBeNull();
    expect(document.querySelector("[data-t3-open-finder]")).toBeNull();
  });

  it("does not duplicate the T3 menu's native action", async () => {
    const controller = new AbortController();
    mountCopyThreadReference({
      pluginId: "t3sidebar",
      signal: controller.signal,
    });
    const row = threadRow("thr_t3");

    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    const menu = threadMenu();
    const nativeItem = document.createElement("div");
    nativeItem.setAttribute("data-radix-context-menu-item", "");
    nativeItem.textContent = "Copy thread reference";
    menu.append(nativeItem);
    const nativeFinder = document.createElement("div");
    nativeFinder.setAttribute("data-radix-context-menu-item", "");
    nativeFinder.textContent = "Open in Finder";
    menu.append(nativeFinder);
    await flushDom();

    expect(menu.textContent?.match(/Copy thread reference/g)).toHaveLength(1);
    expect(menu.querySelector("[data-t3-copy-ref]")).toBeNull();
    expect(menu.querySelector("[data-t3-open-finder]")).toBeNull();
    expect(menu.querySelectorAll("svg[data-t3-thread-menu-icon]")).toHaveLength(
      3,
    );
    controller.abort();
  });

  it("does not reuse a thread id after an unrelated right click", async () => {
    const controller = new AbortController();
    mountCopyThreadReference({
      pluginId: "t3sidebar",
      signal: controller.signal,
    });
    const row = threadRow("thr_stale");

    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    document.body.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true }),
    );
    const menu = threadMenu();
    await flushDom();

    expect(menu.querySelector("[data-t3-copy-ref]")).toBeNull();
    controller.abort();
  });

  it("updates the reference when the host reuses one menu element", async () => {
    const controller = new AbortController();
    mountCopyThreadReference({
      pluginId: "t3sidebar",
      signal: controller.signal,
    });
    const firstRow = threadRow("thr_first");
    const secondRow = threadRow("thr_second");

    firstRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    const menu = threadMenu();
    await flushDom();
    const item = menu.querySelector<HTMLElement>("[data-t3-copy-ref]");
    item?.click();

    secondRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    await flushDom();
    item?.click();

    expect(writeText).toHaveBeenNthCalledWith(1, "bb://thread/thr_first");
    expect(writeText).toHaveBeenNthCalledWith(2, "bb://thread/thr_second");
    controller.abort();
  });
});
