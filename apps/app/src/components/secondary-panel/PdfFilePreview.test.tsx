// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfFilePreview } from "./PdfFilePreview";
import { prefersSafariPdfViewer } from "./pdf-source";

const openUrl = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/lib/app-navigation-host", () => ({
  useAppNavigationHost: () => ({ openUrl }),
}));

const WEBKIT = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
const iPhone = {
  maxTouchPoints: 5,
  platform: "iPhone",
  userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) ${WEBKIT}`,
};
const mac = {
  platform: "MacIntel",
  userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT}`,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("PDF preview", () => {
  it("picks Safari on iPhone and iPad WebKit only", () => {
    expect(prefersSafariPdfViewer(iPhone)).toBe(true);
    expect(prefersSafariPdfViewer({ ...mac, maxTouchPoints: 5 })).toBe(true);
    expect(prefersSafariPdfViewer({ ...mac, maxTouchPoints: 0 })).toBe(false);
  });

  it("opens in Safari from the button on iPhone, without downloading it first", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", iPhone);
    const view = render(
      <PdfFilePreview
        path="reports/quarter one.pdf"
        reloadCount={0}
        url="/files/quarter%20one.pdf"
      />,
    );
    expect(view.container.querySelector("iframe")).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open in Safari" }));
    expect(openUrl).toHaveBeenCalledWith({
      url: new URL("/files/quarter%20one.pdf", window.location.href).href,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a response that is not a PDF", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<script></script>", {
            headers: { "content-type": "text/html" },
          }),
      ),
    );
    const view = render(
      <PdfFilePreview path="spoofed.pdf" reloadCount={0} url="/files/a.pdf" />,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The file response was not a PDF.",
    );
    expect(view.container.querySelector("iframe")).toBeNull();
  });
});
