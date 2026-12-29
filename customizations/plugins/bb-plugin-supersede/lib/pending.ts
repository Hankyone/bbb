export const PENDING_STORAGE_KEY = "bb-supersede-pending";
export const MENTIONED_STORAGE_KEY = "bb-supersede-mentioned";
export const FRESH_STORAGE_KEY = "bb-supersede-fresh";
export const SUPERSEDE_CHANNEL = "supersede";
export const PENDING_TTL_MS = 2 * 60 * 60 * 1000;

export type PendingAttach = {
  threadId: string;
  title: string;
  projectId: string | null;
  attachedAt: number;
};

export function parsePending(raw: unknown): PendingAttach | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.threadId !== "string" || row.threadId.trim().length === 0) {
    return null;
  }
  return {
    threadId: row.threadId,
    title: typeof row.title === "string" && row.title.trim() ? row.title : "Untitled thread",
    projectId: typeof row.projectId === "string" ? row.projectId : null,
    attachedAt: typeof row.attachedAt === "number" ? row.attachedAt : Date.now(),
  };
}

export function readSessionPending(): PendingAttach | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    return parsePending(JSON.parse(sessionStorage.getItem(PENDING_STORAGE_KEY) ?? "null"));
  } catch {
    return null;
  }
}

export function peekFreshAttach(): boolean {
  if (typeof sessionStorage === "undefined") return false;
  return sessionStorage.getItem(FRESH_STORAGE_KEY) === "1";
}

export function consumeFreshAttach(): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.removeItem(FRESH_STORAGE_KEY);
}

export function clearSessionPending(): void {
  sessionStorage.removeItem(PENDING_STORAGE_KEY);
  sessionStorage.removeItem(MENTIONED_STORAGE_KEY);
  sessionStorage.removeItem(FRESH_STORAGE_KEY);
}
