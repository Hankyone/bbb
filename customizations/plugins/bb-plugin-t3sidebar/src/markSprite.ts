export const WORKING_PATTERNS = ["wave", "orbit", "ripple"] as const;
export type WorkingPattern = (typeof WORKING_PATTERNS)[number];

const LOOP_FRAMES = 24;
const FRAME_MS = 50;
const REST = 0.22;
const STILL = 0.7;

const DELAYS: Record<WorkingPattern, readonly (number | null)[]> = {
  wave: [0, 1, 2, 1, 2, 3, 2, 3, 4].map((step) => step / 8),
  orbit: [0, 1, 2, 7, null, 3, 6, 5, 4].map((step) =>
    step === null ? null : step / 8,
  ),
  ripple: [2, 1, 2, 1, 0, 1, 2, 1, 2].map((step) => step / 5),
};

export function workingPatternFor(threadId: string): WorkingPattern {
  let hash = 0;
  for (let index = 0; index < threadId.length; index += 1)
    hash = (hash * 31 + threadId.charCodeAt(index)) >>> 0;
  return WORKING_PATTERNS[hash % WORKING_PATTERNS.length]!;
}

export interface MarkGrid {
  dot: number;
  gap: number;
  size: number;
}

export function markGrid(devicePixelRatio: number): MarkGrid {
  const dot = Math.max(1, Math.round(3 * devicePixelRatio));
  const gap = Math.max(1, Math.round(2 * devicePixelRatio));
  return { dot, gap, size: 3 * dot + 2 * gap };
}

export function dotOpacity(
  pattern: WorkingPattern,
  dot: number,
  frame: number,
): number {
  const delay = DELAYS[pattern][dot]!;
  if (frame === LOOP_FRAMES) return STILL;
  if (delay === null) return REST;
  const phase = (((frame / LOOP_FRAMES - delay) % 1) + 1) % 1;
  const lit =
    phase < 0.18 ? phase / 0.18 : phase < 0.55 ? 1 - (phase - 0.18) / 0.37 : 0;
  return Math.round((REST + (1 - REST) * lit) * 100) / 100;
}

export function markSpriteSvg(pattern: WorkingPattern, grid: MarkGrid): string {
  const { dot, gap, size } = grid;
  const height = size * (LOOP_FRAMES + 1);
  const radius = Math.round((dot / 3) * 100) / 100;
  let dots = "";
  for (let frame = 0; frame <= LOOP_FRAMES; frame += 1)
    for (let index = 0; index < 9; index += 1) {
      const x = (index % 3) * (dot + gap);
      const y = Math.floor(index / 3) * (dot + gap) + frame * size;
      dots += `<rect x="${x}" y="${y}" width="${dot}" height="${dot}" rx="${radius}" opacity="${dotOpacity(pattern, index, frame)}"/>`;
    }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${height}" viewBox="0 0 ${size} ${height}" preserveAspectRatio="none">${dots}</svg>`;
}

export function workingMarkCss(devicePixelRatio: number): string {
  const grid = markGrid(devicePixelRatio);
  const px = (devicePixels: number) =>
    `${(devicePixels / devicePixelRatio + 0.001).toFixed(4)}px`;
  const sprites = WORKING_PATTERNS.map(
    (pattern) =>
      `.t3-mark[data-t3-mark="${pattern}"]{--t3-mark-sprite:url("data:image/svg+xml,${encodeURIComponent(markSpriteSvg(pattern, grid))}")}`,
  ).join("\n");
  return `
.t3-tone-mark { color: color-mix(in oklab, var(--timeline-accent) 82%, var(--sidebar-foreground)); }
.t3-tone-failed { color: color-mix(in oklab, var(--destructive-text) 55%, var(--sidebar-foreground)); }
.t3-needs-dot {
  background: var(--attention);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--attention) 45%, var(--sidebar-foreground));
}
.t3-mark {
  display: block;
  flex: none;
  overflow: hidden;
  position: relative;
  width: ${px(grid.size)};
  height: ${px(grid.size)};
}
.t3-mark-frames {
  --t3-mark-end: translateY(${(-grid.size * LOOP_FRAMES) / devicePixelRatio}px);
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: ${px(grid.size * (LOOP_FRAMES + 1))};
  background: currentColor;
  -webkit-mask: var(--t3-mark-sprite) 0 0 / 100% 100% no-repeat;
  mask: var(--t3-mark-sprite) 0 0 / 100% 100% no-repeat;
}
[data-t3-on-screen] > .t3-mark-frames {
  animation: t3-mark-play ${LOOP_FRAMES * FRAME_MS}ms steps(${LOOP_FRAMES}) infinite;
}
@keyframes t3-mark-play {
  to { transform: var(--t3-mark-end); }
}
@media (prefers-reduced-motion: reduce) {
  .t3-mark-frames,
  [data-t3-on-screen] > .t3-mark-frames {
    animation: none;
    transform: var(--t3-mark-end);
  }
}
${sprites}`.trim();
}

let installed = false;

export function ensureWorkingMarkStyles(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document
    .querySelectorAll("style[data-t3-working-mark], style[data-t3-working-orb]")
    .forEach((tag) => tag.remove());
  const style = document.createElement("style");
  style.dataset.t3WorkingMark = "";
  document.head.appendChild(style);
  const draw = () => {
    const ratio = window.devicePixelRatio || 1;
    style.textContent = workingMarkCss(ratio);
    if (typeof window.matchMedia !== "function") return;
    window
      .matchMedia(`(resolution: ${ratio}dppx)`)
      .addEventListener("change", draw, { once: true });
  };
  draw();
}
