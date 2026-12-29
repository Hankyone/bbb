// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { HostScopedFilePreviewTabContent } from "./ThreadSecondaryPanelTabContent";

vi.mock("@/hooks/useLocalFileLinkOpener", () => ({
  useLocalFileLinkOpener: () => ({ openLink: () => false }),
  useThreadFileLinkOpener: () => ({ openLink: () => false }),
}));

vi.mock("@pierre/diffs/react", async () => {
  const React = await import("react");
  return {
    File: () => null,
    VirtualizerContext: React.createContext(undefined),
    useWorkerPool: () => null,
  };
});

const file = {
  content: "",
  exists: true,
  mimeType: "text/plain",
  revision: 1,
};
const heads = vi.fn();
const downloads = vi.fn();
let brokenMedia = false;

function save(content: string) {
  file.content = content;
  file.exists = true;
  file.revision += 1;
}

async function serve(url: string, init?: RequestInit): Promise<Response> {
  const isHead = init?.method === "HEAD";
  (isHead ? heads : downloads)(url);
  if (!file.exists) {
    return Response.json({ code: "ENOENT", message: "gone" }, { status: 404 });
  }
  return new Response(isHead ? null : file.content, {
    headers: {
      "content-type": file.mimeType,
      etag: `${isHead ? "" : "W/"}"file-${file.revision}"`,
    },
  });
}

class FakeImage extends EventTarget {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_url: string) {
    const type = brokenMedia ? "error" : "load";
    queueMicrotask(() => {
      this.dispatchEvent(new Event(type));
      (brokenMedia ? this.onerror : this.onload)?.();
    });
  }
}

function open(path: string, mimeType: string, content: string | null) {
  Object.assign(file, {
    content: content ?? "",
    exists: content !== null,
    mimeType,
    revision: 1,
  });
  const { wrapper: Wrapper } = createQueryClientTestHarness();
  const tab = (isPanelOpen: boolean) => (
    <Wrapper>
      <HostScopedFilePreviewTabContent
        activePath={path}
        hostId="host-1"
        isPanelOpen={isPanelOpen}
        lineRange={null}
      />
    </Wrapper>
  );
  const view = render(tab(true));
  return {
    ...view,
    setPanelOpen: (value: boolean) => view.rerender(tab(value)),
  };
}

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const indicator = () => screen.queryByRole("button", { name: "File changed" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", serve);
  vi.stubGlobal("Image", FakeImage);
  brokenMedia = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("an open file that changes on disk", () => {
  it("offers the new web page and loads it on one click", async () => {
    const view = open("/site/page.html", "text/html", "<h1>One</h1>");
    await pass(100);
    const firstFrame = view.container.querySelector("iframe");
    await pass(20_000);
    expect(indicator()).toBeNull();
    expect(downloads).toHaveBeenCalledTimes(1);

    save("<h1>Two</h1>");
    await pass(7_000);
    expect(indicator()).not.toBeNull();
    expect(downloads).toHaveBeenCalledTimes(1);
    expect(view.container.querySelectorAll("iframe")).toHaveLength(1);

    fireEvent.click(indicator()!);
    await pass(100);
    expect(indicator()).toBeNull();
    const [shown, next] = view.container.querySelectorAll("iframe");
    expect(shown).toBe(firstFrame);
    fireEvent.load(next!);
    expect(view.container.querySelectorAll("iframe")).toHaveLength(1);
    await pass(20_000);
    expect(indicator()).toBeNull();
  });

  it("reloads an unchanged page from the refresh button", async () => {
    const view = open("/site/page.html", "text/html", "<h1>One</h1>");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Refresh file" }));
    await pass(100);
    expect(view.container.querySelectorAll("iframe")).toHaveLength(2);
  });

  it("gives a changed picture a new address, and keeps the old one if the new one is broken", async () => {
    const view = open("/shots/a.png", "image/png", "one");
    const source = () =>
      view.container.querySelector("img")?.getAttribute("src");
    await pass(6_000);
    expect(source()).toBe("/api/v1/hosts/host-1/files/shots/a.png");

    save("two");
    await pass(7_000);
    brokenMedia = true;
    fireEvent.click(indicator()!);
    await pass(100);
    expect(source()).toBe("/api/v1/hosts/host-1/files/shots/a.png");
    expect(indicator()).not.toBeNull();

    brokenMedia = false;
    fireEvent.click(indicator()!);
    await pass(100);
    expect(source()).toBe("/api/v1/hosts/host-1/files/shots/a.png?v=file-2");
    await pass(7_000);
    expect(indicator()).toBeNull();
  });

  it("updates text by itself without showing the indicator", async () => {
    open("/notes/a.csv", "text/csv", "name\nAda");
    await pass(100);
    expect(screen.getByLabelText(/CSV preview/u)).not.toBeNull();
    save("title\nGrace");
    await pass(7_000);
    expect(screen.getByText("title")).not.toBeNull();
    expect(indicator()).toBeNull();
  });

  it("asks before replacing text the user has selected", async () => {
    open("/notes/a.csv", "text/csv", "name\nAda");
    await pass(100);
    document.getSelection()?.selectAllChildren(screen.getByText("name"));
    save("title\nGrace");
    await pass(7_000);
    expect(screen.queryByText("title")).toBeNull();
    fireEvent.click(indicator()!);
    await pass(100);
    expect(screen.getByText("title")).not.toBeNull();
  });

  it("stays quiet while a file is being written, then says it changed once", async () => {
    open("/site/page.html", "text/html", "<h1>One</h1>");
    await pass(100);
    for (let write = 0; write < 40; write += 1) {
      save(`<h1>${"x".repeat(write)}`);
      await pass(700);
      expect(indicator()).toBeNull();
    }
    await pass(7_000);
    expect(indicator()).not.toBeNull();
  });

  it("does not report a file that is replaced as deleted", async () => {
    open("/site/page.html", "text/html", "<h1>One</h1>");
    await pass(4_900);
    file.exists = false;
    await pass(600);
    save("<h1>Two</h1>");
    await pass(200);
    expect(screen.queryByText("File deleted")).toBeNull();
    await pass(7_000);
    expect(indicator()).not.toBeNull();
  });

  it("keeps a deleted file on screen and says so, then recovers", async () => {
    const view = open("/site/page.html", "text/html", "<h1>One</h1>");
    await pass(100);
    file.exists = false;
    await pass(7_000);
    expect(screen.getByText("File deleted")).not.toBeNull();
    expect(view.container.querySelector("iframe")).not.toBeNull();
    save("<h1>Two</h1>");
    await pass(7_000);
    expect(screen.queryByText("File deleted")).toBeNull();
    expect(indicator()).not.toBeNull();
  });

  it("opens a file that did not exist yet as soon as it does", async () => {
    const view = open("/site/page.html", "text/html", null);
    await pass(3_000);
    expect(screen.getByRole("alert").textContent).toBe("File not found.");
    save("<h1>One</h1>");
    await pass(7_000);
    expect(view.container.querySelector("iframe")).not.toBeNull();
  });

  it("shows a PDF without leaving the panel, and keeps it until the new one is ready", async () => {
    const objectUrls: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      objectUrls.push(`blob:pdf-${objectUrls.length + 1}`);
      return objectUrls.at(-1)!;
    });
    const revoked = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const keepPdfPlace = vi.fn(async () => {});
    vi.stubGlobal("bbDesktop", { keepPdfPlace });
    const view = open("/out/report.pdf", "application/pdf", "%PDF one %%EOF");
    await pass(6_000);
    const frames = () => [...view.container.querySelectorAll("iframe")];
    const sources = () => frames().map((frame) => frame.getAttribute("src"));
    expect(sources()).toEqual(["blob:pdf-1"]);
    fireEvent.load(frames()[0]!);
    await pass(10);

    save("%PDF half of two");
    await pass(7_000);
    fireEvent.click(indicator()!);
    await pass(100);
    expect(sources()).toEqual(["blob:pdf-1"]);
    expect(indicator()).not.toBeNull();

    save("%PDF two %%EOF");
    await pass(7_000);
    fireEvent.click(indicator()!);
    await pass(100);
    expect(sources()).toEqual(["blob:pdf-1", "blob:pdf-2"]);
    expect(revoked).not.toHaveBeenCalled();
    fireEvent.load(frames()[1]!);
    await pass(10);
    expect(keepPdfPlace).toHaveBeenCalledWith({
      fromUrl: "blob:pdf-1",
      toUrl: "blob:pdf-2",
    });
    expect(sources()).toEqual(["blob:pdf-2"]);
    expect(revoked).toHaveBeenCalledWith("blob:pdf-1");
    expect(indicator()).toBeNull();
  });

  it("never frames a response that is not a PDF", async () => {
    const view = open("/out/fake.pdf", "application/pdf", "%PDF %%EOF");
    file.mimeType = "text/html";
    await pass(100);
    expect(view.container.querySelector("iframe[src^='blob:']")).toBeNull();
  });

  it("asks the server nothing while the panel is closed or the window is hidden", async () => {
    const view = open("/site/page.html", "text/html", "<h1>One</h1>");
    await pass(11_000);
    expect(heads.mock.calls.length).toBeGreaterThan(1);
    view.setPanelOpen(false);
    heads.mockClear();
    await pass(60_000);
    expect(heads).not.toHaveBeenCalled();

    view.setPanelOpen(true);
    await pass(100);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    heads.mockClear();
    await pass(60_000);
    expect(heads).not.toHaveBeenCalled();

    save("<h1>Two</h1>");
    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    await pass(1_500);
    expect(indicator()).not.toBeNull();
  });
});
