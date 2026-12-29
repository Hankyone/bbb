// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dotOpacity,
  markGrid,
  markSpriteSvg,
  WORKING_PATTERNS,
  workingMarkCss,
  workingPatternFor,
} from "./markSprite";

const SCALES = [1, 1.1, 1.25, 1.5, 1.75, 2, 2.625, 3];

describe("working mark", () => {
  it.each(SCALES)(
    "keeps dots and gaps on whole device pixels at %sx",
    (scale) => {
      const { dot, gap, size } = markGrid(scale);
      for (const length of [dot, gap, size])
        expect(Number.isInteger(length)).toBe(true);
      expect(dot / gap).toBeGreaterThan(1);
      expect(dot / gap).toBeLessThanOrEqual(2);
      const box = Number(
        /\.t3-mark \{[^}]*width: ([\d.]+)px/.exec(workingMarkCss(scale))![1],
      );
      expect(Math.floor(box * scale * 64) / 64).toBeCloseTo(size, 1);
      expect(box * scale).toBeGreaterThanOrEqual(size);
      expect(box).toBeLessThanOrEqual(16);
      const numbers = [
        ...markSpriteSvg("wave", markGrid(scale)).matchAll(
          / (?:x|y|width|height)="([\d.]+)"/g,
        ),
      ].map(([, value]) => Number(value));
      expect(numbers.every(Number.isInteger)).toBe(true);
    },
  );

  it.each(WORKING_PATTERNS)(
    "%s keeps lit dots clearly brighter than resting ones, and loops",
    (pattern) => {
      const frames = Array.from({ length: 24 }, (_, frame) =>
        Array.from({ length: 9 }, (_, dot) => dotOpacity(pattern, dot, frame)),
      );
      const contrast = frames.map(
        (frame) => Math.max(...frame) - Math.min(...frame),
      );
      expect(Math.max(...contrast)).toBeGreaterThan(0.7);
      expect(
        contrast.filter((value) => value > 0.3).length,
      ).toBeGreaterThanOrEqual(16);
      const jump = (from: number, to: number) =>
        Math.max(
          ...frames[from]!.map((value, dot) =>
            Math.abs(value - frames[to]![dot]!),
          ),
        );
      const largest = Math.max(
        ...frames.slice(1).map((_, index) => jump(index, index + 1)),
      );
      expect(jump(23, 0)).toBeLessThanOrEqual(largest + 0.01);
      const still = Array.from({ length: 9 }, (_, dot) =>
        dotOpacity(pattern, dot, 24),
      );
      expect(new Set(still).size).toBe(1);
    },
  );

  it("spreads threads over every pattern and keeps each thread's own", () => {
    const ids = Array.from({ length: 60 }, (_, index) => `thr_${index}`);
    expect(new Set(ids.map(workingPatternFor)).size).toBe(3);
    expect(workingPatternFor("thr_7")).toBe(workingPatternFor("thr_7"));
  });
});

describe("working mark styles", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("redraws once when the window moves to a screen with another scale", async () => {
    vi.resetModules();
    const listeners: (() => void)[] = [];
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: (_: string, listener: () => void) =>
        listeners.push(listener),
    }));
    vi.stubGlobal("devicePixelRatio", 1);
    const { ensureWorkingMarkStyles } = await import("./markSprite");
    ensureWorkingMarkStyles();
    ensureWorkingMarkStyles();
    const tags = () => document.querySelectorAll("style[data-t3-working-mark]");
    expect(tags()).toHaveLength(1);
    expect(tags()[0]!.textContent).toContain("width: 13.0010px");
    vi.stubGlobal("devicePixelRatio", 1.5);
    listeners.at(-1)!();
    expect(tags()).toHaveLength(1);
    expect(tags()[0]!.textContent).toContain("width: 14.0010px");
    expect(listeners).toHaveLength(2);
  });
});
