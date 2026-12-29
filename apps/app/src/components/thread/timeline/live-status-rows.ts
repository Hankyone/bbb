import type { ThreadExecutionState } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";

export function rowsWithoutLiveStatusDuplicates(
  rows: TimelineRow[],
  execution: ThreadExecutionState | undefined,
): TimelineRow[] {
  if (!execution || !["retrying", "compacting"].includes(execution.phase)) {
    return rows;
  }
  return rows.flatMap((row) => {
    if (row.kind === "system") {
      if (
        row.systemKind === "operation" &&
        row.operationKind === "compaction" &&
        row.status === "pending" &&
        row.startedAt === execution.compactionStartedAt
      ) {
        return [];
      }
      if (
        row.systemKind === "reconnect" &&
        execution.phase === "retrying" &&
        (row.createdAt === execution.startedAt ||
          (execution.compactionStartedAt !== null &&
            row.createdAt >= execution.compactionStartedAt &&
            row.createdAt <= execution.startedAt))
      ) {
        return [];
      }
    }
    if (row.kind === "turn" && row.children !== null) {
      const children = [
        ...rowsWithoutLiveStatusDuplicates(row.children, execution),
      ];
      if (children.length === row.children.length) return [row];
      return children.length > 0 ? [{ ...row, children }] : [];
    }
    return [row];
  });
}
