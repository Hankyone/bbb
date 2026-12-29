import { performance } from "node:perf_hooks";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { ThreadEventType } from "@bb/domain";
import type { DbConnection, DbTransaction } from "../connection.js";
import {
  eventPayloadDictionaries,
  eventPayloads,
  events,
  promptHistoryEntries,
  threadCompactions,
  threadSearchSegments,
} from "../schema.js";
import {
  eventData,
  packableEventDataSql,
  packEventData,
  type PackedEventData,
} from "./event-data.js";
import { ACTIVE_THREAD_STATUSES } from "./maintenance.js";
import { promptHistoryInputInEvent } from "./prompt-history.js";
import { storedEventSearchText, TEXT_IN_EVENT } from "./thread-search-text.js";

export const THREAD_COMPACTION_ARCHIVE_DELAY_MS = 60 * 60_000;
export const THREAD_COMPACTION_ADVANCE_WORK_BUDGET_MS = 8;
const KEYS_PER_READ = 32;

export interface ThreadCompactionPosition {
  afterKey: number;
  step: "events" | "prompts" | "segments";
  threadId: string;
}

interface CompactionStep {
  compact(tx: DbTransaction, threadId: string, key: number): void;
  keysAfter(threadId: string, afterKey: number): SQL;
  next: ThreadCompactionPosition["step"] | null;
}

export function pickThreadToCompact(
  db: DbConnection,
  args: { excludedThreadIds: ReadonlySet<string>; now: number },
): string | null {
  return (
    db.get<{ id: string }>(sql`
      SELECT id FROM threads
      WHERE archived_at <= ${args.now - THREAD_COMPACTION_ARCHIVE_DELAY_MS}
        AND deleted_at IS NULL
        AND visibility = 'visible'
        AND status NOT IN ${[...ACTIVE_THREAD_STATUSES]}
        AND id NOT IN (SELECT value FROM json_each(${JSON.stringify([...args.excludedThreadIds])}))
        AND NOT EXISTS (
          SELECT 1 FROM thread_compactions
          WHERE thread_id = threads.id AND compacted_at > threads.archived_at
        )
        AND NOT EXISTS (
          SELECT 1 FROM thread_pruning_work WHERE thread_id = threads.id
        )
      LIMIT 1
    `)?.id ?? null
  );
}

function latestDictionary(tx: DbTransaction) {
  return (
    tx
      .select()
      .from(eventPayloadDictionaries)
      .orderBy(desc(eventPayloadDictionaries.id))
      .limit(1)
      .get() ?? null
  );
}

function storeDictionary(
  tx: DbTransaction,
  dictionary: PackedEventData["dictionary"],
): number | null {
  if (dictionary === null || dictionary.id !== null)
    return dictionary?.id ?? null;
  return tx
    .insert(eventPayloadDictionaries)
    .values({ content: dictionary.content })
    .returning({ id: eventPayloadDictionaries.id })
    .get().id;
}

const STEPS: Record<ThreadCompactionPosition["step"], CompactionStep> = {
  prompts: {
    next: "segments",
    keysAfter: (threadId, afterKey) => sql`
      SELECT rowid AS key FROM prompt_history_entries
      WHERE thread_id = ${threadId} AND rowid > ${afterKey}
        AND input <> ${TEXT_IN_EVENT}
      ORDER BY rowid LIMIT ${KEYS_PER_READ}`,
    compact: (tx, _threadId, key) => {
      tx.update(promptHistoryEntries)
        .set({ input: TEXT_IN_EVENT })
        .where(
          and(
            sql`rowid = ${key}`,
            eq(promptHistoryEntries.input, promptHistoryInputInEvent),
          ),
        )
        .run();
    },
  },
  segments: {
    next: "events",
    keysAfter: (threadId, afterKey) => sql`
      SELECT rowid AS key FROM thread_search_segments
      WHERE thread_id = ${threadId} AND rowid > ${afterKey}
        AND source_seq IS NOT NULL AND text <> ${TEXT_IN_EVENT}
      ORDER BY rowid LIMIT ${KEYS_PER_READ}`,
    compact: (tx, _threadId, key) => {
      const row = tx.get<{
        data: string;
        text: string;
        type: ThreadEventType;
      }>(sql`
        SELECT segment.text AS text, ${events.type} AS type, ${eventData} AS data
        FROM thread_search_segments AS segment
        JOIN events ON events.thread_id = segment.thread_id
          AND events.sequence = segment.source_seq
        WHERE segment.rowid = ${key}`);
      if (row === undefined || storedEventSearchText(row) !== row.text) return;
      tx.update(threadSearchSegments)
        .set({ text: TEXT_IN_EVENT })
        .where(sql`rowid = ${key}`)
        .run();
    },
  },
  events: {
    next: null,
    keysAfter: (threadId, afterKey) => sql`
      SELECT sequence AS key FROM events
      WHERE thread_id = ${threadId} AND sequence > ${afterKey}
        AND ${packableEventDataSql}
      ORDER BY sequence LIMIT ${KEYS_PER_READ}`,
    compact: (tx, threadId, key) => {
      const row = tx.get<{ data: string; id: string }>(sql`
        SELECT id, data FROM events
        WHERE thread_id = ${threadId} AND sequence = ${key}`);
      if (row === undefined) return;
      const packed = packEventData(row.data, () => latestDictionary(tx));
      if (packed === null) return;
      const stored = {
        dictionaryId: storeDictionary(tx, packed.dictionary),
        payload: packed.payload,
      };
      tx.insert(eventPayloads)
        .values({ eventId: row.id, ...stored })
        .onConflictDoUpdate({ target: eventPayloads.eventId, set: stored })
        .run();
      tx.update(events)
        .set({ data: packed.skeleton })
        .where(eq(events.id, row.id))
        .run();
    },
  },
};

export function advanceThreadCompaction(
  db: DbConnection,
  position: ThreadCompactionPosition,
  now: number,
): ThreadCompactionPosition | null {
  return db.transaction(
    (tx) => {
      const deadline =
        performance.now() + THREAD_COMPACTION_ADVANCE_WORK_BUDGET_MS;
      const { threadId } = position;
      let { afterKey, step } = position;
      for (;;) {
        const { compact, keysAfter, next } = STEPS[step];
        const rows = tx.all<{ key: number }>(keysAfter(threadId, afterKey));
        for (const { key } of rows) {
          compact(tx, threadId, key);
          afterKey = key;
          if (performance.now() >= deadline) return { afterKey, step, threadId };
        }
        if (rows.length === KEYS_PER_READ) continue;
        if (next === null) break;
        step = next;
        afterKey = 0;
      }
      tx.insert(threadCompactions)
        .values({ threadId, compactedAt: now })
        .onConflictDoUpdate({
          target: threadCompactions.threadId,
          set: { compactedAt: now },
        })
        .run();
      return null;
    },
    { behavior: "immediate" },
  );
}
