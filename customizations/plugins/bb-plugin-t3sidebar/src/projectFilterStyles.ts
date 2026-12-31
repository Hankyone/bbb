export const PROJECT_FILTER_STYLES = `
.t3-project-filters {
  padding: 10px 11px 8px;
}
.t3-project-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(53px, 1fr));
  grid-auto-rows: 32px;
  gap: 7px;
}
.t3-project-tile {
  --t3-project-accent: var(--timeline-accent);
  --t3-project-edge: color-mix(in oklab, var(--sidebar-foreground) 10%, transparent);
  --t3-project-border: 1px;
  --t3-project-motion: var(--t3-project-accent);
  --t3-project-peak: var(--sidebar-foreground);
  --t3-project-surface: color-mix(in oklch, var(--sidebar-foreground) 3%, var(--sidebar));
  position: relative;
  height: 32px;
  border-radius: 6px;
  isolation: isolate;
  background: var(--t3-project-surface);
  transition: background 150ms;
}
.t3-project-tile[data-shelved="true"] .t3-project-icon {
  opacity: 0.6;
}
.t3-project-tile[data-selected="true"] {
  --t3-project-surface: color-mix(in oklch, var(--t3-project-accent) 39%, var(--sidebar));
}
/* The project of the thread on screen gets the accent OUTLINE — "you are
   here" — while a completed project gets a small accent DOT. The two markers
   are deliberately different shapes so they can't be confused. */
.t3-project-tile[data-current="true"] {
  --t3-project-edge: var(--t3-project-accent);
  --t3-project-border: 2px;
}
/* Done lights up the thread-count badge itself in teal — the number becomes
   the "finished" marker, no extra dot or border. */
.t3-project-tile[data-done="true"] .t3-project-count {
  background: var(--t3-project-accent);
  color: var(--ink);
}
.t3-project-tile[data-waiting="true"] {
  --t3-project-edge: var(--attention);
}
.t3-project-tile[data-error="true"] {
  --t3-project-edge: var(--destructive);
  --t3-project-motion: var(--t3-project-edge);
}
.t3-project-tile:hover {
  --t3-project-surface: color-mix(in oklch, var(--t3-project-accent) 15%, var(--sidebar));
}
.t3-project-tile[data-selected="true"]:hover {
  --t3-project-surface: color-mix(in oklch, var(--t3-project-accent) 45%, var(--sidebar));
}
.t3-project-button {
  box-sizing: border-box;
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin: 0;
  padding: 0 5px;
  border: 0;
  border-radius: inherit;
  color: var(--sidebar-foreground);
  background: var(--t3-project-surface);
  box-shadow: inset 0 0 0 var(--t3-project-border) var(--t3-project-edge);
  cursor: pointer;
  touch-action: manipulation;
}
.t3-project-icon {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
}
.t3-project-icon > img {
  width: 100%;
  height: 100%;
}
.t3-project-count {
  box-sizing: border-box;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 4px;
  line-height: 1;
  background: color-mix(in oklab, currentColor 7%, transparent);
}
.t3-project-button:focus-visible,
.t3-activity-filter:focus-visible,
.t3-sort-toggle:focus-visible {
  outline: 2px solid var(--sidebar-ring);
  outline-offset: 2px;
}
/* The glow and the ring each reveal a turning comet. The comet is painted once
   and the compositor turns it, so the tile never repaints. */
.t3-project-orbit {
  position: absolute;
  inset: -1px;
  border-radius: 7px;
  overflow: hidden;
  pointer-events: none;
}
.t3-project-orbit[data-part="glow"] {
  z-index: 0;
  filter: blur(3px);
  opacity: .58;
}
.t3-project-orbit[data-part="ring"] {
  z-index: 2;
  padding: 2px;
  -webkit-mask: linear-gradient(var(--ink) 0 0) content-box, linear-gradient(var(--ink) 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(var(--ink) 0 0) content-box, linear-gradient(var(--ink) 0 0);
  mask-composite: exclude;
}
.t3-project-tile[data-done="true"] > .t3-project-orbit[data-part="ring"] {
  inset: -2px;
  border-radius: 8px;
  padding: 1.5px;
}
.t3-project-comet {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 150%;
  aspect-ratio: 1;
  translate: -50% -50%;
  background: conic-gradient(
    transparent 0deg 190deg,
    color-mix(in oklab, var(--t3-project-motion) 14%, transparent) 220deg,
    color-mix(in oklab, var(--t3-project-motion) 65%, transparent) 268deg,
    var(--t3-project-motion) 305deg,
    var(--t3-project-peak) 327deg,
    var(--t3-project-motion) 343deg,
    transparent 360deg);
}
[data-t3-on-screen] > .t3-project-comet {
  animation: t3-project-orbit 3400ms steps(68) infinite;
}
/* Compact filter bar: icon+count tabs bunched into a segmented track,
   with a single icon toggle for sort on the right. */
.t3-filterbar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}
/* One solid bordered control holding every segment. */
.t3-activity-filters {
  display: flex;
  align-items: stretch;
  flex: 1;
  min-width: 0;
  padding: 2px;
  border-radius: 7px;
  border: 1px solid color-mix(in oklab, var(--sidebar-foreground) 14%, transparent);
  background: color-mix(in oklab, var(--sidebar-foreground) 4%, transparent);
}
.t3-activity-filter {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-width: 0;
  gap: 3px;
  padding: 4px 3px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: color-mix(in oklch, var(--sidebar) 26%, var(--sidebar-foreground));
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  transition: background 120ms, color 120ms;
}
/* Selected reads as a filled segment pressed into the same control — a hair
   of accent, not a floating card. */
.t3-activity-filter[aria-pressed="true"] {
  background: color-mix(in oklab, var(--timeline-accent) 22%, transparent);
  color: var(--sidebar-foreground);
}
.t3-activity-filter:hover { color: var(--sidebar-foreground); }
.t3-activity-count {
  line-height: 1;
  font-variant-numeric: tabular-nums;
  opacity: .75;
}
.t3-activity-filter[aria-pressed="true"] .t3-activity-count {
  opacity: 1;
}
/* Sort toggle matches the segmented control: same border, same height. */
.t3-sort-toggle {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 26px;
  align-self: stretch;
  padding: 0;
  border: 1px solid color-mix(in oklab, var(--sidebar-foreground) 14%, transparent);
  border-radius: 7px;
  background: color-mix(in oklab, var(--sidebar-foreground) 4%, transparent);
  color: color-mix(in oklch, var(--sidebar) 26%, var(--sidebar-foreground));
  cursor: pointer;
  touch-action: manipulation;
  transition: background 120ms, color 120ms;
}
.t3-group-chips {
  display: flex;
  gap: 4px;
  margin-top: 8px;
  overflow-x: auto;
  scrollbar-width: none;
}
.t3-group-chip {
  flex: none;
  padding: 2px 8px;
  border: 1px solid color-mix(in oklab, var(--sidebar-foreground) 14%, transparent);
  border-radius: 999px;
  background: transparent;
  color: color-mix(in oklch, var(--sidebar) 26%, var(--sidebar-foreground));
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
}
.t3-group-tag {
  min-width: 0;
  overflow: hidden;
  padding: 0 6px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--timeline-accent) 22%, transparent);
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.t3-group-chip:hover {
  color: var(--sidebar-foreground);
}
.t3-group-chip[aria-pressed="true"] {
  background: color-mix(in oklab, var(--timeline-accent) 22%, transparent);
  border-color: var(--timeline-accent);
  color: var(--sidebar-foreground);
}
.t3-sort-toggle[aria-pressed="true"] {
  background: color-mix(in oklab, var(--timeline-accent) 22%, transparent);
  color: var(--sidebar-foreground);
}
.t3-sort-toggle:disabled {
  cursor: progress;
}
.t3-sort-toggle:hover {
  color: var(--sidebar-foreground);
  background: color-mix(in oklab, var(--sidebar-foreground) 8%, transparent);
}
.t3-project-tooltip {
  max-width: min(265px, var(--radix-tooltip-content-available-width));
  padding: 9px 11px;
  border: 1px solid color-mix(in oklab, var(--popover-foreground) 13%, transparent);
  border-radius: 6px;
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: 0 5px 16px color-mix(in oklab, var(--background) 27%, transparent);
  pointer-events: none;
  animation: none;
}
.t3-project-tooltip strong {
  display: block;
  margin-bottom: 3px;
}
@keyframes t3-project-orbit {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  [data-t3-on-screen] > .t3-project-comet,
  .t3-project-comet {
    animation: none;
    transform: rotate(45deg);
  }
  .t3-project-tile { transition: none; }
}
`;
