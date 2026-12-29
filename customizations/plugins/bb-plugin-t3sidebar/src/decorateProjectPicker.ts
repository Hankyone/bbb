export interface ProjectIconRow {
  id: string;
  name: string;
  dataUri: string | null;
}

export type ProjectIconCollection =
  | readonly ProjectIconRow[]
  | ReadonlyMap<string, ProjectIconRow>;

function isProjectArray(
  projects: ProjectIconCollection,
): projects is readonly ProjectIconRow[] {
  return Array.isArray(projects);
}

export const PROJECT_CONTROL = "[data-promptbox-project-control]";
export const SIDEBAR_PROJECT_ITEM = "[data-sidebar-sticky-project-item]";
export const PROJECT_SUMMARY_CHIP = '[data-option-display][title^="Project: "]';
export const HEADER_PROJECT_CHIP = "[data-t3-project-chip]";
export const THREAD_TITLE = ".bb-thread-title";
export const HEADER_ICON_ATTR = "data-t3-header-project-icon";
export const ICON_ATTR = "data-t3-project-icon";
export const ICON_ID_ATTR = "data-t3-project-id";
export const HIDDEN_ATTR = "data-t3-project-icon-hidden";
export const CLEAR_ATTR = "data-t3-project-clear";
export const NO_PROJECT_ITEM = /don't work in a project/i;

const SKIP_LABELS = new Set([
  "project",
  "new project",
  "creating...",
  "don't work in a project",
  "work in a project",
  "no project",
]);

export function matchProject(
  label: string,
  projects: ProjectIconCollection,
): ProjectIconRow | null {
  const name = label.trim();
  if (!name || SKIP_LABELS.has(name.toLowerCase())) return null;
  if (isProjectArray(projects)) {
    return projects.find((project) => project.name === name) ?? null;
  }
  return projects.get(name) ?? null;
}

export function indexProjects(
  projects: readonly ProjectIconRow[],
): ReadonlyMap<string, ProjectIconRow> {
  return new Map(projects.map((project) => [project.name, project]));
}

export function readProjectMenuLabel(item: Element): string {
  const clone = item.cloneNode(true) as Element;
  for (const icon of clone.querySelectorAll(`[${ICON_ATTR}]`)) {
    icon.remove();
  }
  return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function readTriggerLabel(control: Element): string {
  const full = control.querySelector("[data-promptbox-full-label]");
  const compact = control.querySelector("[data-promptbox-compact-label]");
  return (full?.textContent ?? compact?.textContent ?? "").trim();
}

export function createProjectIconNode(project: ProjectIconRow): HTMLElement {
  const node = project.dataUri
    ? document.createElement("img")
    : document.createElement("span");
  node.setAttribute(ICON_ATTR, "");
  node.setAttribute(ICON_ID_ATTR, project.id);
  node.setAttribute("aria-hidden", "true");
  node.style.width = "14px";
  node.style.height = "14px";
  node.style.flexShrink = "0";
  node.style.borderRadius = "2px";
  node.style.objectFit = "contain";
  node.style.pointerEvents = "none";

  if (node instanceof HTMLImageElement && project.dataUri) {
    node.src = project.dataUri;
    node.alt = "";
  } else {
    node.textContent = project.name.trim().slice(0, 1).toUpperCase();
    node.style.display = "inline-flex";
    node.style.alignItems = "center";
    node.style.justifyContent = "center";
    node.style.fontSize = "9px";
    node.style.fontWeight = "700";
    node.style.background =
      "color-mix(in oklab, currentColor 16%, transparent)";
  }
  return node;
}

export function applyProjectIcon(host: Element, project: ProjectIconRow): void {
  const existing = host.querySelector(`[${ICON_ATTR}]`);
  if (projectIconNodeMatches(existing, project)) {
    return;
  }

  const node = createProjectIconNode(project);
  if (existing) {
    existing.replaceWith(node);
    return;
  }

  const folder = firstVisibleSvg(host);
  if (folder) folder.setAttribute(HIDDEN_ATTR, "");

  const row = folder?.parentElement ?? host;
  row.insertBefore(node, folder ?? row.firstChild);
}

function projectIconNodeMatches(
  existing: Element | null,
  project: ProjectIconRow,
): boolean {
  if (
    !(existing instanceof HTMLElement) ||
    existing.dataset.t3ProjectId !== project.id
  ) {
    return false;
  }
  if (project.dataUri) {
    return (
      existing instanceof HTMLImageElement &&
      existing.getAttribute("src") === project.dataUri
    );
  }
  return !(existing instanceof HTMLImageElement);
}

export function readSidebarProjectLabel(item: Element): string {
  const titled = item.querySelector("span[title]");
  if (titled instanceof HTMLElement && titled.title.trim()) {
    return titled.title.trim();
  }
  return (item.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function decorateSidebarProjects(
  root: ParentNode,
  projects: ProjectIconCollection,
): void {
  for (const item of root.querySelectorAll(SIDEBAR_PROJECT_ITEM)) {
    const project = matchProject(readSidebarProjectLabel(item), projects);
    if (!project) {
      item.querySelector(`[${ICON_ATTR}]`)?.remove();
      continue;
    }
    applySidebarProjectIcon(item, project);
  }
}

function readSummaryChipLabel(item: Element): string {
  const full = item.querySelector("[data-promptbox-full-label]");
  const label = (full?.textContent ?? item.getAttribute("title") ?? "")
    .replace(/^Project:\s*/i, "")
    .trim();
  return label;
}

export function decorateProjectSummaryChips(
  root: ParentNode,
  projects: ProjectIconCollection,
): void {
  for (const item of root.querySelectorAll(PROJECT_SUMMARY_CHIP)) {
    const project = matchProject(readSummaryChipLabel(item), projects);
    if (!project) {
      item.querySelector(`[${ICON_ATTR}]`)?.remove();
      continue;
    }
    applyProjectIcon(item, project);
  }
}

export function decorateHeaderTitles(root: ParentNode): void {
  for (const header of root.querySelectorAll("header")) {
    const chip = header.querySelector<HTMLElement>(HEADER_PROJECT_CHIP);
    const title = header.querySelector<HTMLElement>(THREAD_TITLE);
    if (!title) continue;
    const existing = title.querySelector(`[${HEADER_ICON_ATTR}]`);
    if (!chip) {
      existing?.remove();
      continue;
    }
    const projectId = chip.dataset.t3ProjectId ?? "";
    const source =
      chip.querySelector<HTMLElement>(`[${ICON_ATTR}]`) ??
      (chip.firstElementChild instanceof HTMLElement
        ? chip.firstElementChild
        : null);
    if (
      existing instanceof HTMLElement &&
      existing.dataset.t3ProjectId === projectId &&
      source &&
      (existing.tagName === source.tagName ||
        !(source instanceof HTMLImageElement))
    ) {
      continue;
    }
    existing?.remove();
    if (!source) continue;
    const badge = source.cloneNode(true) as HTMLElement;
    badge.setAttribute(HEADER_ICON_ATTR, "");
    badge.setAttribute(ICON_ID_ATTR, projectId);
    badge.style.width = "15px";
    badge.style.height = "15px";
    badge.style.marginRight = "6px";
    badge.style.verticalAlign = "-2px";
    badge.style.display = "inline-block";
    title.prepend(badge);
  }
}

export function applySidebarProjectIcon(
  host: Element,
  project: ProjectIconRow,
): void {
  const existing = host.querySelector(`[${ICON_ATTR}]`);
  if (projectIconNodeMatches(existing, project)) {
    return;
  }
  existing?.remove();

  const label =
    [...host.querySelectorAll("span[title]")].find(
      (node) => node.getAttribute("title")?.trim() === project.name,
    ) ?? host.querySelector("span[title]");
  const row = label?.parentElement ?? host;
  row.insertBefore(createProjectIconNode(project), label ?? row.firstChild);
}

export function collectRenderedProjects(
  root: ParentNode,
  projects: ProjectIconCollection,
): ProjectIconRow[] {
  const found = new Map<string, ProjectIconRow>();
  const add = (label: string): void => {
    const project = matchProject(label, projects);
    if (project) found.set(project.id, project);
  };

  for (const control of root.querySelectorAll(PROJECT_CONTROL)) {
    add(readTriggerLabel(control));
  }
  for (const item of root.querySelectorAll(PROJECT_SUMMARY_CHIP)) {
    add(readSummaryChipLabel(item));
  }
  for (const item of root.querySelectorAll("[role='menuitem']")) {
    add(readProjectMenuLabel(item));
  }
  for (const item of root.querySelectorAll("[cmdk-item]")) {
    const id = item.getAttribute("data-value") ?? "";
    if (!id) continue;
    const project = projectById(id, projects);
    if (project) found.set(project.id, project);
  }
  for (const item of root.querySelectorAll(SIDEBAR_PROJECT_ITEM)) {
    add(readSidebarProjectLabel(item));
  }
  return [...found.values()];
}

function firstVisibleSvg(host: Element): SVGElement | null {
  for (const svg of host.querySelectorAll("svg")) {
    if (!svg.hasAttribute(HIDDEN_ATTR)) return svg;
  }
  return null;
}

export function findNoProjectMenuItem(
  root: ParentNode = document,
): HTMLElement | null {
  for (const item of root.querySelectorAll("[role='menuitem']")) {
    const label = readProjectMenuLabel(item);
    if (NO_PROJECT_ITEM.test(label) && item instanceof HTMLElement) return item;
  }
  return null;
}

type FiberNode = {
  memoizedProps?: unknown;
  pendingProps?: unknown;
  return?: FiberNode | null;
};

function fiberFrom(node: Element): FiberNode | null {
  for (const key of Object.getOwnPropertyNames(node)) {
    if (
      key.startsWith("__reactFiber") ||
      key.startsWith("__reactInternalInstance")
    ) {
      return (node as unknown as Record<string, FiberNode>)[key] ?? null;
    }
  }
  return null;
}

function isProjectPickerProps(
  props: unknown,
): props is { onChange: (value: string | null) => void; projects: unknown[] } {
  if (!props || typeof props !== "object") return false;
  const row = props as Record<string, unknown>;
  return typeof row.onChange === "function" && Array.isArray(row.projects);
}

export function findProjectOnChange(
  start: Element,
): ((value: string | null) => void) | null {
  let el: Element | null = start;
  while (el) {
    let fiber = fiberFrom(el);
    while (fiber) {
      const props = fiber.memoizedProps ?? fiber.pendingProps;
      if (isProjectPickerProps(props)) return props.onChange;
      fiber = fiber.return ?? null;
    }
    el = el.parentElement;
  }
  return null;
}

export function clearProjectSelection(control: Element): void {
  const onChange = findProjectOnChange(control);
  if (onChange) {
    onChange(null);
    return;
  }
  if (!(control instanceof HTMLElement)) return;
  control.click();
  const tryClick = (attempt: number) => {
    const item = findNoProjectMenuItem();
    if (item) {
      item.click();
      return;
    }
    if (attempt < 10) window.setTimeout(() => tryClick(attempt + 1), 16);
  };
  tryClick(0);
}

function removeClearButton(control: Element): void {
  control.querySelector(`[${CLEAR_ATTR}]`)?.remove();
}

function ensureClearButton(control: Element): void {
  const existing = control.querySelector(`[${CLEAR_ATTR}]`);
  if (existing) return;

  const icon = control.querySelector(`[${ICON_ATTR}]`);
  const folder = firstVisibleSvg(control);
  const row = icon?.parentElement ?? folder?.parentElement ?? control;

  const clear = document.createElement("span");
  clear.setAttribute(CLEAR_ATTR, "");
  clear.setAttribute("role", "button");
  clear.setAttribute("aria-label", "Don't work in a project");
  clear.title = "Don't work in a project";
  clear.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>';
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  clear.addEventListener("pointerdown", stop);
  clear.addEventListener("click", (event) => {
    stop(event);
    clearProjectSelection(control);
  });
  row.insertBefore(clear, icon ?? folder ?? row.firstChild);
}

export function decorateProjectControl(
  control: Element,
  projects: ProjectIconCollection,
): void {
  const project = matchProject(readTriggerLabel(control), projects);
  if (!project) {
    control.querySelector(`[${ICON_ATTR}]`)?.remove();
    removeClearButton(control);
    return;
  }
  applyProjectIcon(control, project);
  ensureClearButton(control);
}

function projectById(
  id: string,
  projects: ProjectIconCollection,
): ProjectIconRow | null {
  if (isProjectArray(projects)) {
    return projects.find((project) => project.id === id) ?? null;
  }
  for (const project of projects.values()) {
    if (project.id === id) return project;
  }
  return null;
}

export function decorateProjectMenu(
  root: ParentNode,
  projects: ProjectIconCollection,
): void {
  for (const item of root.querySelectorAll("[role='menuitem']")) {
    const label = readProjectMenuLabel(item);
    const project = matchProject(label, projects);
    if (!project) continue;
    applyProjectIcon(item, project);
  }
  for (const item of root.querySelectorAll("[cmdk-item]")) {
    const id = item.getAttribute("data-value") ?? "";
    const project = id ? projectById(id, projects) : null;
    if (!project) {
      item.querySelector(`[${ICON_ATTR}]`)?.remove();
      continue;
    }
    applyProjectIcon(item, project);
  }
}
