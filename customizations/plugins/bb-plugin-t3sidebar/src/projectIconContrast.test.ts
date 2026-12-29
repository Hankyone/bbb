import { describe, expect, it } from "vitest";
import {
  adaptiveContrastTone,
  contrastTone,
  isPlatePixel,
  markPixelVisible,
} from "./projectIconContrast";

function pixels(
  colors: Array<[red: number, green: number, blue: number, alpha?: number]>,
): Uint8ClampedArray {
  return new Uint8ClampedArray(
    colors.flatMap(([red, green, blue, alpha = 255]) => [
      red,
      green,
      blue,
      alpha,
    ]),
  );
}

describe("project icon contrast", () => {
  it.each([
    ["unselected pin", { r: 89, g: 100, b: 112 }],
    ["selected pin", { r: 114, g: 135, b: 145 }],
    ["thread card", { r: 92, g: 106, b: 118 }],
    ["light surface", { r: 236, g: 234, b: 230 }],
  ])(
    "preserves the DailyBudget sun and green tile on a %s",
    (_name, background) => {
      const icon = pixels([
        ...Array<[number, number, number]>(90).fill([32, 59, 50]),
        ...Array<[number, number, number]>(10).fill([248, 249, 245]),
      ]);

      expect(adaptiveContrastTone(icon, background)).toBeNull();
    },
  );

  it("keeps a teal brand mark on a dark slate sidebar", () => {
    const background = { r: 85, g: 96, b: 108 };
    const tealMark = pixels([
      [147, 210, 204],
      [147, 210, 204],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);

    expect(markPixelVisible({ r: 147, g: 210, b: 204 }, background)).toBe(true);
    expect(adaptiveContrastTone(tealMark, background)).toBeNull();
  });

  it("flattens the same teal mark on a teal selected surface", () => {
    const background = { r: 168, g: 201, b: 197 };
    const tealMark = pixels([[147, 210, 204]]);

    expect(adaptiveContrastTone(tealMark, background)).toBe("dark");
    expect(contrastTone(background)).toBe("dark");
  });

  it("keeps a mixed logo when a meaningful part already reads", () => {
    const background = { r: 94, g: 107, b: 119 };
    const mixedLogo = pixels([
      [92, 147, 146],
      [92, 147, 146],
      [10, 18, 24],
      [240, 245, 246],
    ]);

    expect(adaptiveContrastTone(mixedLogo, background)).toBeNull();
  });

  it("keeps a filled teal icon on the dark sidebar", () => {
    const background = { r: 94, g: 107, b: 119 };
    const filledIcon = pixels(Array(16).fill([150, 210, 208]));

    expect(adaptiveContrastTone(filledIcon, background)).toBeNull();
  });

  it("keeps a muted but still readable mark", () => {
    const background = { r: 94, g: 107, b: 119 };
    const readableMark = pixels([[177, 193, 201]]);

    expect(adaptiveContrastTone(readableMark, background)).toBeNull();
  });

  it("ignores transparent image padding", () => {
    const background = { r: 174, g: 214, b: 211 };
    const icon = pixels([
      [0, 0, 0, 0],
      [31, 48, 51],
      [0, 0, 0, 0],
    ]);

    expect(adaptiveContrastTone(icon, background)).toBeNull();
  });

  it("keeps a dark glyph when the cream plate matches the popover", () => {
    const background = { r: 236, g: 234, b: 230 };
    const icon = pixels([
      [242, 239, 232],
      [242, 239, 232],
      [242, 239, 232],
      [33, 30, 26],
    ]);

    expect(adaptiveContrastTone(icon, background)).toBeNull();
  });

  it("flattens a dark wordmark that disappears on the dark sidebar", () => {
    const background = { r: 85, g: 96, b: 108 };
    const mark = pixels([
      [32, 32, 32],
      [32, 32, 32],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);

    expect(adaptiveContrastTone(mark, background)).toBe("light");
  });

  it("keeps a red mark on a light popover", () => {
    const background = { r: 236, g: 234, b: 230 };
    const mark = pixels([
      [240, 48, 48],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);

    expect(adaptiveContrastTone(mark, background)).toBeNull();
  });

  it("treats a near-matching dark tile as plate, not as the mark", () => {
    const canvas = { r: 44, g: 51, b: 58 };
    const plate = { r: 21, g: 25, b: 30 };

    expect(isPlatePixel(plate, canvas)).toBe(true);
    expect(markPixelVisible(plate, canvas)).toBe(false);
  });

  it("keeps a teal center on a dark plate sitting on the dark picker canvas", () => {
    const canvas = { r: 44, g: 51, b: 58 };
    const icon = pixels([
      [21, 25, 30],
      [21, 25, 30],
      [21, 25, 30],
      [21, 25, 30],
      [21, 25, 30],
      [21, 25, 30],
      [21, 25, 30],
      [147, 210, 204],
    ]);

    expect(adaptiveContrastTone(icon, canvas)).toBeNull();
  });

  it("flattens a dark plate with no remaining mark on the dark picker canvas", () => {
    const canvas = { r: 44, g: 51, b: 58 };
    const plate = pixels([
      [21, 25, 30],
      [21, 25, 30],
      [21, 25, 30],
      [21, 25, 30],
    ]);

    expect(adaptiveContrastTone(plate, canvas)).toBe("light");
  });
});
