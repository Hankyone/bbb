import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findProjectIcon } from "./findProjectIcon";

const fixturesPath = fileURLToPath(
  new URL("./test-fixtures/project-icons", import.meta.url),
);

describe("findProjectIcon", () => {
  it("uses a real monorepo favicon before the root tech-stack fallback", () => {
    const result = findProjectIcon(path.join(fixturesPath, "monorepo"));

    expect(result.kind).toBe("favicon");
    expect(result.svgData).toContain("alpha-project-icon");
    expect(result.svgData).not.toContain("zeta-project-icon");
  });

  it("prefers a brand mark over an apple-touch plate", () => {
    const result = findProjectIcon(path.join(fixturesPath, "brand-over-apple"));

    expect(result.kind).toBe("favicon");
    expect(result.svgData).toContain("brand-mark-icon");
  });

  it("finds an Xcode app icon in the target folder named after the project", () => {
    const result = findProjectIcon(path.join(fixturesPath, "xcodeapp"));

    expect(result.kind).toBe("appicon");
    expect(result.dataUri).toBe(
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAMAAABFaP0WAAAAA1BMVEUAAP+KeNJXAAAAC0lEQVQI12NgAAEAAAYAAWb0yWwAAAAASUVORK5CYII=",
    );
  });

  it("renders the TypeScript fallback with the correct TS glyph", () => {
    const result = findProjectIcon(path.join(fixturesPath, "typescript"));

    expect(result.kind).toBe("tech-stack");
    expect(result.svgData).toContain(">TS</text>");
    expect(result.svgData).not.toContain(">Tc</text>");
  });
});
