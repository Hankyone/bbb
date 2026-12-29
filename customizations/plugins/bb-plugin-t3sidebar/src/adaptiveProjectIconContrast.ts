import { ICON_ATTR } from "./decorateProjectPicker";
import { touchesOutsideTimeline } from "./timelineMutations";
import {
  adaptiveContrastTone,
  type ContrastTone,
  type Rgb,
} from "./projectIconContrast";

const STYLE_ID = "t3-adaptive-project-icon-contrast";
const CONTRAST_ATTR = "data-t3-project-icon-contrast";
const ICON_SELECTOR = `img[${ICON_ATTR}]`;
const SAMPLE_SIZE = 32;
const SETTLE_DELAY_MS = 180;

export const ADAPTIVE_PROJECT_ICON_STYLE = `
${ICON_SELECTOR}[${CONTRAST_ATTR}="dark"]{filter:brightness(0) saturate(100%)!important;opacity:1!important}
${ICON_SELECTOR}[${CONTRAST_ATTR}="light"]{filter:brightness(0) saturate(100%) invert(1)!important;opacity:1!important}
`;

interface Rgba extends Rgb {
  a: number;
}

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = ADAPTIVE_PROJECT_ICON_STYLE;
  document.head.append(style);
}

function composite(front: Rgba, back: Rgba): Rgba {
  const alpha = front.a + back.a * (1 - front.a);
  if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (front.r * front.a + back.r * back.a * (1 - front.a)) / alpha,
    g: (front.g * front.a + back.g * back.a * (1 - front.a)) / alpha,
    b: (front.b * front.a + back.b * back.a * (1 - front.a)) / alpha,
    a: alpha,
  };
}

function createColorReader(): (value: string) => Rgba | null {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return () => null;
  const cache = new Map<string, Rgba | null>();

  return (value: string): Rgba | null => {
    const cached = cache.get(value);
    if (cached !== undefined) return cached;
    const color = parseColor(context, value);
    cache.set(value, color);
    return color;
  };
}

function parseColor(
  context: CanvasRenderingContext2D,
  value: string,
): Rgba | null {
  try {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "rgba(0, 0, 0, 0)";
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
    return { r: r!, g: g!, b: b!, a: alpha! / 255 };
  } catch {
    return null;
  }
}

function effectiveBackground(
  icon: HTMLImageElement,
  readColor: (value: string) => Rgba | null,
): Rgb | null {
  let accumulated: Rgba = { r: 0, g: 0, b: 0, a: 0 };

  for (
    let element = icon.parentElement;
    element;
    element = element.parentElement
  ) {
    const layer = readColor(getComputedStyle(element).backgroundColor);
    if (!layer || layer.a === 0) continue;
    accumulated = composite(accumulated, layer);
    if (accumulated.a >= 0.995) break;
  }

  if (accumulated.a < 0.995) {
    const page = readColor(
      getComputedStyle(document.documentElement).backgroundColor,
    );
    if (page) accumulated = composite(accumulated, page);
  }
  if (accumulated.a < 0.995) {
    accumulated = composite(accumulated, { r: 255, g: 255, b: 255, a: 1 });
  }

  return { r: accumulated.r, g: accumulated.g, b: accumulated.b };
}

function sampleIcon(src: string): Promise<Uint8ClampedArray | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = SAMPLE_SIZE;
        canvas.height = SAMPLE_SIZE;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return resolve(null);
        context.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        resolve(
          context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data.slice(),
        );
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

export function mountAdaptiveProjectIconContrast({
  signal,
}: {
  signal: AbortSignal;
}): () => void {
  ensureStyle();
  const readColor = createColorReader();
  const samples = new Map<string, Promise<Uint8ClampedArray | null>>();
  const tones = new Map<string, ContrastTone | null>();
  let animationFrame: number | null = null;
  let settleTimer: number | null = null;

  const checkIcon = async (icon: HTMLImageElement): Promise<void> => {
    const src = icon.currentSrc || icon.src;
    const background = effectiveBackground(icon, readColor);
    if (!src || !background) return;

    let sample = samples.get(src);
    if (!sample) {
      sample = sampleIcon(src);
      samples.set(src, sample);
    }
    const pixels = await sample;
    if (signal.aborted || !icon.isConnected || !pixels) return;
    if ((icon.currentSrc || icon.src) !== src) return;

    const toneKey = `${background.r},${background.g},${background.b}|${src}`;
    let tone = tones.get(toneKey);
    if (tone === undefined) {
      tone = adaptiveContrastTone(pixels, background);
      tones.set(toneKey, tone);
    }
    if (tone === null) {
      if (icon.hasAttribute(CONTRAST_ATTR)) icon.removeAttribute(CONTRAST_ATTR);
    } else if (icon.getAttribute(CONTRAST_ATTR) !== tone) {
      icon.setAttribute(CONTRAST_ATTR, tone);
    }
  };

  const scan = (): void => {
    animationFrame = null;
    for (const icon of document.querySelectorAll<HTMLImageElement>(
      ICON_SELECTOR,
    )) {
      void checkIcon(icon);
    }
  };
  const schedule = (): void => {
    if (signal.aborted || animationFrame !== null) return;
    animationFrame = requestAnimationFrame(scan);
  };
  const scheduleAfterTransition = (): void => {
    schedule();
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = null;
      schedule();
    }, SETTLE_DELAY_MS);
  };

  const observer = new MutationObserver((mutations) => {
    if (touchesOutsideTimeline(mutations)) schedule();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme", "src"],
    childList: true,
    subtree: true,
  });
  document.addEventListener("pointerover", scheduleAfterTransition, true);
  document.addEventListener("pointerout", scheduleAfterTransition, true);
  document.addEventListener("focusin", scheduleAfterTransition, true);
  document.addEventListener("focusout", scheduleAfterTransition, true);
  document.addEventListener("transitionend", schedule, true);
  schedule();

  const dispose = (): void => {
    observer.disconnect();
    document.removeEventListener("pointerover", scheduleAfterTransition, true);
    document.removeEventListener("pointerout", scheduleAfterTransition, true);
    document.removeEventListener("focusin", scheduleAfterTransition, true);
    document.removeEventListener("focusout", scheduleAfterTransition, true);
    document.removeEventListener("transitionend", schedule, true);
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    for (const icon of document.querySelectorAll(ICON_SELECTOR)) {
      icon.removeAttribute(CONTRAST_ATTR);
      icon.removeAttribute("data-t3-project-icon-debug");
    }
    document.getElementById(STYLE_ID)?.remove();
  };

  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
