export const PROJECT_ICON_BATCH_MAX = 200;

export interface ProjectIconBatchEntry {
  projectId: string;
  src: string | null;
  unavailable: boolean;
}

interface Waiting {
  resolve: (src: string | null) => void;
  reject: (error: unknown) => void;
}

export type FetchProjectIcons = (
  projectIds: string[],
) => Promise<readonly ProjectIconBatchEntry[]>;

export function createProjectIconBatcher() {
  let waiting = new Map<string, Waiting[]>();

  const flush = async (fetchIcons: FetchProjectIcons): Promise<void> => {
    const batch = waiting;
    waiting = new Map();
    const ids = [...batch.keys()];
    for (let start = 0; start < ids.length; start += PROJECT_ICON_BATCH_MAX) {
      const slice = ids.slice(start, start + PROJECT_ICON_BATCH_MAX);
      try {
        const found = new Map(
          (await fetchIcons(slice)).map((entry) => [entry.projectId, entry]),
        );
        for (const id of slice) {
          const entry = found.get(id);
          for (const { resolve, reject } of batch.get(id) ?? []) {
            if (!entry || entry.unavailable) {
              reject(new Error(`Project icon ${id} is unavailable`));
            } else {
              resolve(entry.src);
            }
          }
        }
      } catch (error) {
        for (const id of slice) {
          for (const { reject } of batch.get(id) ?? []) reject(error);
        }
      }
    }
  };

  return (
    projectId: string,
    fetchIcons: FetchProjectIcons,
  ): Promise<string | null> =>
    new Promise((resolve, reject) => {
      if (waiting.size === 0) setTimeout(() => void flush(fetchIcons), 0);
      const waiters = waiting.get(projectId) ?? [];
      waiters.push({ resolve, reject });
      waiting.set(projectId, waiters);
    });
}
