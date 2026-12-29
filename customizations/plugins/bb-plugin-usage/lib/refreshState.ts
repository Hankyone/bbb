import type { UsageRow, UsageSnapshot } from "./contract";

export type ProviderSeed = {
  providerId: string;
  label: string;
  source: string;
};

export function hydrateSnapshot(value: UsageSnapshot | null | undefined): UsageSnapshot {
  const snapshot = value ?? { fetchedAt: 0, refreshing: false, rows: [] };
  return {
    fetchedAt: typeof snapshot.fetchedAt === "number" ? snapshot.fetchedAt : 0,
    refreshing: false,
    rows: (snapshot.rows ?? []).map((row) => ({ ...row, account: row.account ?? null, refreshing: false })),
  };
}

export function placeholderRow(seed: ProviderSeed): UsageRow {
  return {
    providerId: seed.providerId,
    label: seed.label,
    account: null,
    source: seed.source,
    status: "ok",
    planLabel: null,
    windows: [],
    message: null,
    stale: false,
    refreshing: true,
    fetchedAt: null,
    promoModels: [],
  };
}

export function ensureProviderRows(rows: UsageRow[], seeds: ProviderSeed[]): UsageRow[] {
  return seeds.flatMap((seed) => {
    const existing = rows.filter((row) => row.providerId === seed.providerId);
    if (existing.length === 0) return [placeholderRow(seed)];
    return existing.map((row) => ({ ...row, label: seed.label, source: row.source || seed.source }));
  });
}

export function rowIsFresh(row: UsageRow | undefined, intervalMs: number, now = Date.now()): boolean {
  if (!row || row.stale || row.fetchedAt === null || row.fetchedAt <= 0) return false;
  const fetchedAt = row.fetchedAt;
  if (row.status === "ok" && row.windows.some((window) => {
    if (window.resetsAt === null) return false;
    const reset = Date.parse(window.resetsAt);
    return reset <= now && (window.usedPercent !== 0 || reset > fetchedAt);
  })) return false;
  return now - row.fetchedAt < intervalMs;
}

export function withCachedUsage(row: UsageRow, cached: UsageRow | null, now = Date.now()): UsageRow {
  if (row.status !== "error" || !cached || cached.status !== "ok" || cached.windows.length === 0) return row;
  if (!rowIsFresh(cached, 30 * 60_000, now)) return row;
  return { ...cached, account: row.account, stale: true, refreshing: false, message: row.message ?? "Refresh failed." };
}

export function markRowsRefreshing(rows: UsageRow[], ids?: Iterable<string>): UsageRow[] {
  const wanted = ids === undefined ? null : new Set(ids);
  return rows.map((row) => (wanted === null || wanted.has(row.providerId) ? { ...row, refreshing: true } : row));
}

export function replaceProviderRows(rows: UsageRow[], next: UsageRow[]): UsageRow[] {
  const incoming = new Set(next.map((row) => row.providerId));
  const placed = new Set<string>();
  return rows.flatMap((row) => {
    if (!incoming.has(row.providerId)) return [row];
    if (placed.has(row.providerId)) return [];
    placed.add(row.providerId);
    return next.filter((candidate) => candidate.providerId === row.providerId).map((candidate) => ({ ...candidate, refreshing: false }));
  });
}

export function finishRefresh(rows: UsageRow[]): UsageRow[] {
  return rows.map((row) => ({ ...row, refreshing: false }));
}
