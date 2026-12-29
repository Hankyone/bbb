import { createProjectIconBatcher } from "@bb-private/project-icon/projectIconBatch";

export const PROJECT_ICON_CONCURRENCY = 200;
export const PROJECT_ICON_RETRY_MS = 30_000;
export const PROJECT_ICON_PERSIST_MS = 60 * 60 * 1000;
const PROJECT_ICON_STORAGE_KEY = "t3sidebar.projectIcons.v1";

export interface ProjectIconStore {
  read(key: string): string | null | undefined;
  write(key: string, dataUri: string | null): void;
  clear(): void;
}

type StoredIcons = Record<string, { dataUri: string | null; at: number }>;

export function createProjectIconStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined,
  now: () => number = () => Date.now(),
  ttlMs = PROJECT_ICON_PERSIST_MS,
): ProjectIconStore | null {
  if (!storage) return null;
  let icons: StoredIcons | null = null;
  const load = (): StoredIcons => {
    if (icons) return icons;
    try {
      const parsed: unknown = JSON.parse(
        storage.getItem(PROJECT_ICON_STORAGE_KEY) ?? "{}",
      );
      icons =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as StoredIcons)
          : {};
    } catch {
      icons = {};
    }
    return icons;
  };
  const save = () => {
    try {
      storage.setItem(PROJECT_ICON_STORAGE_KEY, JSON.stringify(icons ?? {}));
    } catch {
      return;
    }
  };
  return {
    read(key) {
      const entry = load()[key];
      if (
        !entry ||
        typeof entry.at !== "number" ||
        now() - entry.at > ttlMs ||
        (entry.dataUri !== null && typeof entry.dataUri !== "string")
      ) {
        return undefined;
      }
      return entry.dataUri;
    },
    write(key, dataUri) {
      const current = load();
      const at = now();
      for (const [storedKey, entry] of Object.entries(current)) {
        if (at - entry.at > ttlMs) delete current[storedKey];
      }
      current[key] = { dataUri, at };
      save();
    },
    clear() {
      icons = {};
      try {
        storage.removeItem(PROJECT_ICON_STORAGE_KEY);
      } catch {
        return;
      }
    },
  };
}

type PendingLoad = {
  run: () => Promise<void>;
};

export function createProjectIconQueue(
  concurrency = PROJECT_ICON_CONCURRENCY,
  retryMs = PROJECT_ICON_RETRY_MS,
  scheduleRetry: (retry: () => void, delayMs: number) => void = (
    retry,
    delayMs,
  ) => {
    setTimeout(retry, delayMs);
  },
  store: ProjectIconStore | null = null,
) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("Project icon concurrency must be a positive integer");
  }

  const loads = new Map<string, Promise<string | null>>();
  const settled = new Set<string>();
  const lastKnown = new Map<string, string | null>();
  let storeGeneration = 0;
  const listeners = new Set<() => void>();
  let revision = 0;
  let retryPending = false;
  const pending: PendingLoad[] = [];
  let active = 0;

  const notify = (): void => {
    revision += 1;
    for (const listener of listeners) listener();
  };

  const retryFailedLoads = (): void => {
    if (retryPending) return;
    retryPending = true;
    scheduleRetry(() => {
      retryPending = false;
      notify();
    }, retryMs);
  };

  const drain = (): void => {
    while (active < concurrency) {
      const next = pending.shift();
      if (!next) return;
      active += 1;
      void next.run().finally(() => {
        active -= 1;
        drain();
      });
    }
  };

  const load = (
    key: string,
    producer: () => Promise<string | null>,
  ): Promise<string | null> => {
    const cached = loads.get(key);
    if (cached) return cached;
    const stored = store?.read(key);
    if (stored !== undefined) {
      const ready = Promise.resolve(stored);
      loads.set(key, ready);
      settled.add(key);
      lastKnown.set(key, stored);
      return ready;
    }
    const generationAtStart = storeGeneration;

    let resolveLoad!: (value: string | null) => void;
    const result = new Promise<string | null>((resolve) => {
      resolveLoad = resolve;
    });
    loads.set(key, result);
    pending.push({
      async run() {
        try {
          const dataUri = await producer();
          if (generationAtStart === storeGeneration) store?.write(key, dataUri);
          if (loads.get(key) === result) {
            settled.add(key);
            lastKnown.set(key, dataUri);
          }
          resolveLoad(dataUri);
        } catch {
          if (loads.get(key) === result) loads.delete(key);
          resolveLoad(lastKnown.get(key) ?? null);
          retryFailedLoads();
        }
      },
    });
    drain();
    return result;
  };

  return {
    load,
    peek: (key: string) => lastKnown.get(key),
    getRevision: () => revision,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invalidate: () => {
      loads.clear();
      settled.clear();
      storeGeneration += 1;
      store?.clear();
      notify();
    },
    reload: () => {
      for (const key of settled) loads.delete(key);
      settled.clear();
      notify();
    },
  };
}

export const projectIconQueue = createProjectIconQueue(
  PROJECT_ICON_CONCURRENCY,
  PROJECT_ICON_RETRY_MS,
  undefined,
  createProjectIconStore(globalThis.localStorage),
);

export const batchProjectIcon = createProjectIconBatcher();
