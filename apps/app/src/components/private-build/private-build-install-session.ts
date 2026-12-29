import { z } from "zod";

const STORAGE_KEY = "bb-private-build-install";
const SEEN_FAILURE_KEY = "bb-private-build-install-failure-seen";

const trackedPrivateBuildInstallSchema = z.object({
  id: z.string().min(1),
  version: z.string().nullable(),
  startedAt: z.number(),
});

export type TrackedPrivateBuildInstall = z.infer<
  typeof trackedPrivateBuildInstallSchema
>;

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedInstall: TrackedPrivateBuildInstall | null = null;

function parseTrackedInstall(
  raw: string | null,
): TrackedPrivateBuildInstall | null {
  if (raw === null) return null;
  try {
    const parsed = trackedPrivateBuildInstallSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function getTrackedPrivateBuildInstall(): TrackedPrivateBuildInstall | null {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedInstall = parseTrackedInstall(raw);
  }
  return cachedInstall;
}

export function trackPrivateBuildInstall(
  install: TrackedPrivateBuildInstall,
): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(install));
  emit();
}

export function clearTrackedPrivateBuildInstall(): void {
  sessionStorage.removeItem(STORAGE_KEY);
  emit();
}

export function claimPrivateBuildInstallFailure(installId: string): boolean {
  if (localStorage.getItem(SEEN_FAILURE_KEY) === installId) return false;
  localStorage.setItem(SEEN_FAILURE_KEY, installId);
  return true;
}

export function subscribeTrackedPrivateBuildInstall(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
