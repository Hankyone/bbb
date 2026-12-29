import type { ProjectIconResult } from "./findProjectIcon";

export const PROJECT_ICON_CONCURRENCY = 4;
export const PROJECT_ICON_CACHE_TTL_MS = 15 * 60 * 1000;
export const PROJECT_LIST_CACHE_TTL_MS = 30 * 1000;
export const PROJECT_HOST_RETRY_MS = 60 * 1000;

const DEFAULT_ICON: ProjectIconResult = {
  dataUri: null,
  svgData: null,
  kind: "default",
};

export class ProjectIconHostUnavailableError extends Error {
  constructor(hostId: string) {
    super(`Project icon host ${hostId} is unavailable`);
    this.name = "ProjectIconHostUnavailableError";
  }
}

export interface ProjectIconSource {
  hostId: string;
  path: string;
}

export interface ProjectIconProject {
  id: string;
  name: string;
  sources: ReadonlyArray<ProjectIconSource & { isDefault?: boolean }>;
}

interface ProjectIconServiceOptions {
  listProjects: () => Promise<ReadonlyArray<ProjectIconProject>>;
  findIcon: (source: ProjectIconSource) => Promise<ProjectIconResult>;
  onIconChanged?: () => void;
  stored?: {
    read: (key: string) => ProjectIconResult | null;
    write: (key: string, value: ProjectIconResult) => void;
  };
  concurrency?: number;
  iconTtlMs?: number;
  projectListTtlMs?: number;
  hostRetryMs?: number;
  now?: () => number;
  yieldToEventLoop?: () => Promise<void>;
}

function defaultYield(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function iconSource(
  source: ProjectIconSource | undefined,
): ProjectIconSource | null {
  const path = source?.path.trim() ?? "";
  return source && path ? { hostId: source.hostId, path } : null;
}

export function createProjectIconService({
  listProjects,
  findIcon,
  onIconChanged,
  stored,
  concurrency = PROJECT_ICON_CONCURRENCY,
  iconTtlMs = PROJECT_ICON_CACHE_TTL_MS,
  projectListTtlMs = PROJECT_LIST_CACHE_TTL_MS,
  hostRetryMs = PROJECT_HOST_RETRY_MS,
  now = Date.now,
  yieldToEventLoop = defaultYield,
}: ProjectIconServiceOptions) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("Project icon concurrency must be a positive integer");
  }

  let projectsCache:
    | { expiresAt: number; value: ReadonlyArray<ProjectIconProject> }
    | undefined;
  let projectsInflight: Promise<ReadonlyArray<ProjectIconProject>> | undefined;
  let sourcesById = new Map<string, ProjectIconSource | null>();
  let sourcesByPath = new Map<string, ProjectIconSource>();
  const iconCache = new Map<
    string,
    { expiresAt: number; value: ProjectIconResult }
  >();
  const iconInflight = new Map<string, Promise<ProjectIconResult>>();
  const hostRetryAt = new Map<string, number>();
  const pending: Array<() => void> = [];
  let active = 0;

  const runBounded = <T>(work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const start = (): void => {
        active += 1;
        void work()
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            pending.shift()?.();
          });
      };
      if (active < concurrency) start();
      else pending.push(start);
    });

  const getProjects = async (): Promise<ReadonlyArray<ProjectIconProject>> => {
    if (projectsCache && projectsCache.expiresAt > now()) {
      return projectsCache.value;
    }
    if (projectsInflight) return projectsInflight;
    projectsInflight = listProjects()
      .then((projects) => {
        sourcesById = new Map(
          projects.map((project) => [
            project.id,
            iconSource(
              project.sources.find((row) => row.isDefault) ??
                project.sources[0],
            ),
          ]),
        );
        sourcesByPath = new Map();
        for (const project of projects) {
          for (const row of project.sources) {
            const source = iconSource(row);
            if (source && !sourcesByPath.has(source.path)) {
              sourcesByPath.set(source.path, source);
            }
          }
        }
        projectsCache = {
          expiresAt: now() + projectListTtlMs,
          value: projects,
        };
        return projects;
      })
      .finally(() => {
        projectsInflight = undefined;
      });
    return projectsInflight;
  };

  const loadSource = async (
    source: ProjectIconSource,
  ): Promise<ProjectIconResult> => {
    const key = `${source.hostId}\n${source.path}`;
    const cached = iconCache.get(key);
    if (cached && cached.expiresAt > now()) return cached.value;
    const last = stored?.read(key) ?? null;
    const refreshed = iconInflight.get(key) ?? refreshSource(source, key, last);
    if (!last) return refreshed;
    refreshed.catch(() => undefined);
    return last;
  };

  const refreshSource = (
    source: ProjectIconSource,
    key: string,
    last: ProjectIconResult | null,
  ): Promise<ProjectIconResult> => {
    const unavailable = (): ProjectIconResult => {
      if (last) return last;
      throw new ProjectIconHostUnavailableError(source.hostId);
    };
    const promise = runBounded(async () => {
      await yieldToEventLoop();
      if ((hostRetryAt.get(source.hostId) ?? 0) > now()) return unavailable();
      try {
        const value = await findIcon(source);
        hostRetryAt.delete(source.hostId);
        iconCache.set(key, { expiresAt: now() + iconTtlMs, value });
        if (last?.dataUri !== value.dataUri || last?.kind !== value.kind) {
          stored?.write(key, value);
          if (last) onIconChanged?.();
        }
        return value;
      } catch {
        hostRetryAt.set(source.hostId, now() + hostRetryMs);
        return unavailable();
      }
    }).finally(() => {
      iconInflight.delete(key);
    });
    iconInflight.set(key, promise);
    return promise;
  };

  const getIcon = async ({
    projectId,
    projectPath,
  }: {
    projectId?: string;
    projectPath?: string;
  }): Promise<ProjectIconResult> => {
    const requestedPath = projectPath?.trim() ?? "";
    if (!requestedPath && !projectId) return DEFAULT_ICON;
    await getProjects();
    const source = requestedPath
      ? sourcesByPath.get(requestedPath)
      : sourcesById.get(projectId ?? "");
    return source ? loadSource(source) : DEFAULT_ICON;
  };

  const listMetadata = async () => {
    const projects = await getProjects();
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      dataUri: null,
    }));
  };

  return { getIcon, listMetadata };
}
