import { describe, expect, it } from "vitest";
import { ADAPTIVE_PROJECT_ICON_STYLE } from "./adaptiveProjectIconContrast";

describe("adaptive project icon contrast style", () => {
  it("uses a monochrome fallback without adding an outline or shadow", () => {
    expect(ADAPTIVE_PROJECT_ICON_STYLE).toContain(
      "data-t3-project-icon-contrast",
    );
    expect(ADAPTIVE_PROJECT_ICON_STYLE).toContain("brightness(0)");
    expect(ADAPTIVE_PROJECT_ICON_STYLE).not.toContain("drop-shadow");
    expect(ADAPTIVE_PROJECT_ICON_STYLE).not.toContain("outline");
  });
});
