interface FrozenTitlesDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface FrozenTitles {
  list(): string[];
  set(threadId: string, frozen: boolean): void;
}

export function createFrozenTitles(db: FrozenTitlesDb): FrozenTitles {
  return {
    list: () =>
      (
        db
          .prepare("SELECT thread_id FROM frozen_titles ORDER BY thread_id")
          .all() as { thread_id: string }[]
      ).map((row) => row.thread_id),
    set: (threadId, frozen) => {
      if (frozen) {
        db.prepare(
          "INSERT INTO frozen_titles (thread_id, frozen_at) VALUES (?, ?) ON CONFLICT(thread_id) DO NOTHING",
        ).run(threadId, Date.now());
      } else {
        db.prepare("DELETE FROM frozen_titles WHERE thread_id = ?").run(
          threadId,
        );
      }
    },
  };
}

export function partitionFrozen(
  threadIds: readonly string[],
  frozen: ReadonlySet<string>,
): { retitle: string[]; skippedFrozen: string[] } {
  const unique = [...new Set(threadIds)];
  return {
    retitle: unique.filter((threadId) => !frozen.has(threadId)),
    skippedFrozen: unique.filter((threadId) => frozen.has(threadId)),
  };
}
