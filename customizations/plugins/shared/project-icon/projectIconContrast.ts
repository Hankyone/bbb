export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export type ContrastTone = "dark" | "light";

const DARK: Rgb = { r: 0, g: 0, b: 0 };
const LIGHT: Rgb = { r: 255, g: 255, b: 255 };

const PLATE_DELTA_E = 0.05;
const PLATE_LIGHTNESS_GAP = 0.18;
const PLATE_CHROMA = 0.03;
const MIN_LIGHTNESS_GAP = 0.26;
const MIN_CHROMA = 0.05;
const MIN_CHROMA_DELTA_E = 0.1;
const MONOCHROME_DELTA_E = 0.1;
const FAIL_FRACTION = 0.8;

function linearChannel(channel: number): number {
  const normalized = Math.max(0, Math.min(255, channel)) / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function rgbToOklab(color: Rgb): [number, number, number] {
  const red = linearChannel(color.r);
  const green = linearChannel(color.g);
  const blue = linearChannel(color.b);
  const l = 0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue;
  const m = 0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue;
  const s = 0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

function chroma(lab: [number, number, number]): number {
  return Math.hypot(lab[1], lab[2]);
}

function deltaE(left: Rgb, right: Rgb): number {
  const a = rgbToOklab(left);
  const b = rgbToOklab(right);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function lightnessGap(left: Rgb, right: Rgb): number {
  return Math.abs(rgbToOklab(left)[0] - rgbToOklab(right)[0]);
}

export function relativeLuminance(color: Rgb): number {
  return (
    0.2126 * linearChannel(color.r) +
    0.7152 * linearChannel(color.g) +
    0.0722 * linearChannel(color.b)
  );
}

export function contrastRatio(left: Rgb, right: Rgb): number {
  const leftLuminance = relativeLuminance(left);
  const rightLuminance = relativeLuminance(right);
  const lighter = Math.max(leftLuminance, rightLuminance);
  const darker = Math.min(leftLuminance, rightLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function compositePixel(foreground: Rgb, alpha: number, background: Rgb): Rgb {
  return {
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
  };
}

export function contrastTone(background: Rgb): ContrastTone {
  return contrastRatio(DARK, background) >= contrastRatio(LIGHT, background)
    ? "dark"
    : "light";
}

export function isPlatePixel(foreground: Rgb, background: Rgb): boolean {
  const distance = deltaE(foreground, background);
  if (distance < PLATE_DELTA_E) return true;
  return (
    chroma(rgbToOklab(foreground)) < PLATE_CHROMA &&
    lightnessGap(foreground, background) < PLATE_LIGHTNESS_GAP
  );
}

export function markPixelVisible(foreground: Rgb, background: Rgb): boolean {
  if (isPlatePixel(foreground, background)) return false;
  const distance = deltaE(foreground, background);
  if (lightnessGap(foreground, background) >= MIN_LIGHTNESS_GAP) return true;
  return chroma(rgbToOklab(foreground)) >= MIN_CHROMA && distance >= MIN_CHROMA_DELTA_E;
}

export interface IconContrastStats {
  average: number;
  lowContrastFraction: number;
  visibleCoverage: number;
}

export function iconContrastStats(
  pixels: Uint8ClampedArray,
  background: Rgb,
  lowContrastBoundary = 2.5,
): IconContrastStats | null {
  let totalWeight = 0;
  let weightedContrast = 0;
  let lowContrastWeight = 0;

  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const alpha = pixels[index + 3]! / 255;
    if (alpha < 0.12) continue;

    const displayed = compositePixel(
      { r: pixels[index]!, g: pixels[index + 1]!, b: pixels[index + 2]! },
      alpha,
      background,
    );
    const contrast = contrastRatio(displayed, background);
    const weight = alpha * alpha;
    totalWeight += weight;
    weightedContrast += contrast * weight;
    if (contrast < lowContrastBoundary) lowContrastWeight += weight;
  }

  if (totalWeight === 0) return null;
  return {
    average: weightedContrast / totalWeight,
    lowContrastFraction: lowContrastWeight / totalWeight,
    visibleCoverage: totalWeight / (pixels.length / 4),
  };
}

export function adaptiveContrastTone(
  pixels: Uint8ClampedArray,
  background: Rgb,
  minimumFailFraction = FAIL_FRACTION,
): ContrastTone | null {
  let opaqueWeight = 0;
  let markWeight = 0;
  let failWeight = 0;
  let sourceColor: Rgb | null = null;

  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const alpha = pixels[index + 3]! / 255;
    if (alpha < 0.12) continue;

    const foreground = {
      r: pixels[index]!,
      g: pixels[index + 1]!,
      b: pixels[index + 2]!,
    };
    if (sourceColor && deltaE(foreground, sourceColor) >= MONOCHROME_DELTA_E) {
      return null;
    }
    sourceColor ??= foreground;

    const displayed = compositePixel(
      foreground,
      alpha,
      background,
    );
    const weight = alpha * alpha;
    opaqueWeight += weight;

    if (isPlatePixel(displayed, background)) continue;

    markWeight += weight;
    if (!markPixelVisible(displayed, background)) failWeight += weight;
  }

  if (opaqueWeight === 0) return null;
  if (markWeight === 0) return contrastTone(background);
  if (failWeight / markWeight >= minimumFailFraction) {
    return contrastTone(background);
  }
  return null;
}
