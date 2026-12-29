import {
  collectRenderedProjects,
  decorateHeaderTitles,
  decorateProjectControl,
  decorateProjectMenu,
  decorateProjectSummaryChips,
  decorateSidebarProjects,
  indexProjects,
  PROJECT_CONTROL,
  type ProjectIconRow,
} from "./decorateProjectPicker";
import type { ProjectIconBatchEntry } from "@bb-private/project-icon/projectIconBatch";
import { batchProjectIcon, projectIconQueue } from "./projectIconQueue";
import { touchesOutsideTimeline } from "./timelineMutations";

const STYLE_ID = "t3-project-picker-icons";
const STYLE = `
[data-t3-project-icon-hidden]{display:none!important}
[data-promptbox-project-control]:has([data-t3-project-clear]){overflow:hidden}
[data-t3-project-clear]{display:inline-flex;align-items:center;justify-content:center;align-self:stretch;box-sizing:border-box;width:24px;margin-left:-4px;flex-shrink:0;cursor:pointer;user-select:none}
[data-t3-project-clear] svg{display:block;width:11px;height:11px;opacity:.5}
[data-promptbox-project-control]:hover [data-t3-project-clear] svg{opacity:.85}
[data-t3-project-clear]:hover{background:color-mix(in oklab,currentColor 14%,transparent)}
[data-t3-project-clear]:hover svg{opacity:1}

/* Bound the project dropdown and fade its scrollable edges. The host list
   already scrolls; this caps how tall it can grow and masks the clipped ends
   so it reads as a window onto the full list rather than a wall of rows. */
[aria-label="Project"] [cmdk-list]{
  max-height:min(320px,55dvh)!important;
  overflow-y:auto!important;
  scrollbar-gutter:stable;
  mask-image:linear-gradient(to bottom,transparent 0,black 18px,black calc(100% - 18px),transparent 100%);
  -webkit-mask-image:linear-gradient(to bottom,transparent 0,black 18px,black calc(100% - 18px),transparent 100%);
}
`;

async function loadProjects(pluginId: string): Promise<ProjectIconRow[]> {
  const response = await fetch(
    `/api/v1/plugins/${pluginId}/rpc/listProjectIcons`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  );
  if (!response.ok)
    throw new Error(`Project list request failed (${response.status})`);
  const payload = (await response.json()) as {
    ok?: boolean;
    result?: { projects?: ProjectIconRow[] };
  };
  if (!payload.ok) throw new Error("Project list request failed");
  return payload.result?.projects ?? [];
}

async function loadProjectIcons(
  pluginId: string,
  projectIds: string[],
): Promise<readonly ProjectIconBatchEntry[]> {
  const response = await fetch(
    `/api/v1/plugins/${pluginId}/rpc/getProjectIcons`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectIds }),
    },
  );
  if (!response.ok)
    throw new Error(`Project icon request failed (${response.status})`);
  const payload = (await response.json()) as {
    ok?: boolean;
    result?: { icons?: ProjectIconBatchEntry[] };
  };
  if (!payload.ok) throw new Error("Project icon request failed");
  return payload.result?.icons ?? [];
}

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STYLE;
  document.head.append(style);
}

function paint(projects: readonly ProjectIconRow[]): void {
  const projectIndex = indexProjects(projects);
  for (const control of document.querySelectorAll(PROJECT_CONTROL)) {
    decorateProjectControl(control, projectIndex);
  }
  decorateProjectMenu(document, projectIndex);
  decorateSidebarProjects(document, projectIndex);
  decorateProjectSummaryChips(document, projectIndex);
  decorateHeaderTitles(document);
}

export function mountProjectPickerIcons({
  pluginId,
  signal,
}: {
  pluginId: string;
  signal: AbortSignal;
}): () => void {
  ensureStyle();
  let projects: ProjectIconRow[] = [];
  const loadedIcons = new Map<string, string | null>();
  const requestedIcons = new Set<string>();
  let paintFrame: number | null = null;
  let generation = 0;

  const paintAndLoadRendered = (): void => {
    if (signal.aborted) return;
    paint(projects);
    const projectIndex = indexProjects(projects);
    for (const project of collectRenderedProjects(document, projectIndex)) {
      if (requestedIcons.has(project.id)) continue;
      requestedIcons.add(project.id);
      const requestGeneration = generation;
      void projectIconQueue
        .load(`id:${project.id}`, () =>
          batchProjectIcon(project.id, (projectIds) =>
            loadProjectIcons(pluginId, projectIds),
          ),
        )
        .then((dataUri) => {
          if (requestGeneration !== generation || signal.aborted) return;
          loadedIcons.set(project.id, dataUri);
          const current = projects.find((row) => row.id === project.id);
          if (!current) return;
          current.dataUri = dataUri;
          paint(projects);
        });
    }
  };

  const schedulePaint = (): void => {
    if (paintFrame !== null || signal.aborted) return;
    paintFrame = requestAnimationFrame(() => {
      paintFrame = null;
      paintAndLoadRendered();
      observer.takeRecords();
    });
  };

  const refresh = async () => {
    if (signal.aborted) return;
    try {
      const listed = await loadProjects(pluginId);
      projects = listed.map((project) => ({
        ...project,
        dataUri: loadedIcons.get(project.id) ?? null,
      }));
      paintAndLoadRendered();
    } catch {}
  };

  void refresh();
  const unsubscribe = projectIconQueue.subscribe(() => {
    generation += 1;
    requestedIcons.clear();
    void refresh();
  });
  const interval = window.setInterval(() => {
    if (document.visibilityState === "visible") void refresh();
  }, 60_000);

  const observer = new MutationObserver((mutations) => {
    if (touchesOutsideTimeline(mutations)) schedulePaint();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  signal.addEventListener("abort", () => {
    unsubscribe();
    window.clearInterval(interval);
    observer.disconnect();
    if (paintFrame !== null) cancelAnimationFrame(paintFrame);
    document.getElementById(STYLE_ID)?.remove();
  });

  return () => {
    unsubscribe();
    window.clearInterval(interval);
    observer.disconnect();
    if (paintFrame !== null) cancelAnimationFrame(paintFrame);
    document.getElementById(STYLE_ID)?.remove();
  };
}
