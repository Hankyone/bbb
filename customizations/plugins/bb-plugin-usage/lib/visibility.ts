import type { UsageRow } from "./contract";

type RowState = Pick<UsageRow, "providerId" | "status" | "fetchedAt">;

const PROVIDERS_BB_DETECTS = new Set(["codex", "claude-code", "cursor-ide"]);

export function reportedProviderIds(rows: readonly RowState[]): string[] {
  return [
    ...new Set(
      rows
        .filter((row) => row.status === "ok" && row.fetchedAt !== null)
        .map((row) => row.providerId),
    ),
  ];
}

export function isUsageRowRelevant(
  row: RowState,
  reported: ReadonlySet<string>,
): boolean {
  if (reported.has(row.providerId)) return true;
  switch (row.status) {
    case "ok":
      return row.fetchedAt !== null;
    case "no_subscription":
    case "expired":
      return true;
    case "error":
      return PROVIDERS_BB_DETECTS.has(row.providerId);
    case "not_installed":
    case "unauthenticated":
      return false;
  }
}
