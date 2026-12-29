// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineImageGenerationWorkRow } from "@bb/server-contract";
import { imageViewRow } from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

function generatedImageRow(
  overrides: Partial<TimelineImageGenerationWorkRow> = {},
): TimelineImageGenerationWorkRow {
  return {
    ...imageViewRow({ id: "generated", path: "/tmp/generated.png" }),
    workKind: "image-generation",
    prompt: "Brighten the photo",
    error: null,
    transparentBackground: false,
    ...overrides,
  };
}

function renderRow(row: TimelineImageGenerationWorkRow) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThreadTimelineRows
          timelineRows={[row]}
          threadRuntimeDisplayStatus="idle"
          resolveImageViewSrc={({ path }) => `blob:${path}`}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("generated image rows", () => {
  it("show a finished generated image without a click", () => {
    const { container } = renderRow(generatedImageRow());
    expect(
      container.querySelector("[aria-expanded]")?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      screen.getByRole("button", {
        name: "Open image preview: generated.png",
      }),
    ).toBeTruthy();
  });

  it("keep a failed generation collapsed", () => {
    const { container } = renderRow(
      generatedImageRow({
        status: "error",
        path: null,
        error: "Image generation failed",
      }),
    );
    expect(
      container.querySelector("[aria-expanded]")?.getAttribute("aria-expanded"),
    ).toBe("false");
  });
});
