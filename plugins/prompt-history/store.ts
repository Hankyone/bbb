import {
  environments,
  threads,
  type PluginDatabase,
} from "@get-bb/plugin/tables";
import {
  and,
  between,
  desc,
  eq,
  getTableColumns,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import { entries } from "./table.js";

export const MAX_ENTRY_BYTES = 256 * 1024;

export type Row = typeof entries.$inferSelect;
export type Position = Pick<Row, "createdAt" | "sequence" | "id">;

const IN_EVENT = "";
const requestData = sql.raw(`CASE
    WHEN substr(request.data, 1, 10) = '{"$packed"' THEN (
      SELECT bb_unpack_event_data(payload, (SELECT content FROM event_payload_dictionaries WHERE id = dictionary_id))
      FROM event_payloads WHERE event_id = request.id
    )
    ELSE request.data
  END`);
const isRequest = sql.raw(`request.thread_id = prompt_history_entries.thread_id
    AND request.sequence = prompt_history_entries.request_sequence
    AND request.type = 'client/turn/requested'`);
const inputInEvent = sql<string>`(
  SELECT json_group_array(json(part.value) ORDER BY part.key)
  FROM events AS request, json_each(${requestData}, '$.input') AS part
  WHERE ${isRequest} AND part.value ->> '$.visibility' IS NOT 'agent-only'
)`;
const storedInEvent = sql`${entries.input} = ${sql.raw(`'${IN_EVENT}'`)}`;
const columns = {
  ...getTableColumns(entries),
  input: sql<string>`CASE WHEN ${storedInEvent} THEN ${inputInEvent} ELSE ${entries.input} END`,
};

function prepare(db: PluginDatabase) {
  const short = sql`CASE
    WHEN NOT (${storedInEvent}) THEN octet_length(${entries.input}) <= ${MAX_ENTRY_BYTES}
    WHEN EXISTS (
      SELECT 1 FROM events AS request
      WHERE ${isRequest} AND octet_length(${requestData}) <= ${MAX_ENTRY_BYTES}
    ) THEN 1
    ELSE octet_length(${inputInEvent}) <= ${MAX_ENTRY_BYTES}
  END`;
  const limit = sql.placeholder("limit");
  const newestFirst = [
    desc(entries.createdAt),
    desc(entries.sequence),
    desc(entries.id),
  ];
  const newest = (where?: SQL) =>
    db
      .select(columns)
      .from(entries)
      .where(and(where, short))
      .orderBy(...newestFirst)
      .limit(limit)
      .prepare();
  return {
    newest: newest(),
    older: newest(
      sql`(${entries.createdAt}, ${entries.sequence}, ${entries.id}) < (${sql.placeholder("createdAt")}, ${sql.placeholder("sequence")}, ${sql.placeholder("id")})`,
    ),
    ofThread: newest(
      and(
        eq(entries.threadId, sql.placeholder("threadId")),
        eq(entries.scope, "thread"),
      ),
    ),
    ofProject: db
      .select(columns)
      .from(entries)
      .innerJoin(threads, eq(threads.id, entries.threadId))
      .where(
        and(
          eq(entries.projectId, sql.placeholder("projectId")),
          eq(entries.scope, "project"),
          isNull(threads.deletedAt),
          short,
        ),
      )
      .orderBy(...newestFirst)
      .limit(limit)
      .prepare(),
    thread: db
      .select({ projectId: threads.projectId, hostId: environments.hostId })
      .from(threads)
      .leftJoin(environments, eq(environments.id, threads.environmentId))
      .where(eq(threads.id, sql.placeholder("threadId")))
      .prepare(),
  };
}

export class HistoryStore {
  readonly #db: PluginDatabase;
  readonly #queries: ReturnType<typeof prepare>;

  constructor(db: PluginDatabase) {
    this.#db = db;
    this.#queries = prepare(db);
  }

  add(row: Row): void {
    this.#db.transaction((tx) => {
      tx.insert(entries).values(row).run();
      tx.update(entries)
        .set({ input: IN_EVENT })
        .where(and(eq(entries.id, row.id), eq(entries.input, inputInEvent)))
        .run();
    });
  }

  remove(threadId: string, from: number, to: number): void {
    this.#db
      .delete(entries)
      .where(
        and(
          eq(entries.threadId, threadId),
          between(entries.sequence, from, to),
        ),
      )
      .run();
  }

  page(before: Position | null, limit: number): Row[] {
    return before === null
      ? this.#queries.newest.all({ limit })
      : this.#queries.older.all({ ...before, limit });
  }

  ofProject(projectId: string, limit: number): Row[] {
    return this.#queries.ofProject.all({ projectId, limit });
  }

  ofThread(threadId: string, limit: number): Row[] {
    return this.#queries.ofThread.all({ threadId, limit });
  }

  thread(threadId: string) {
    return this.#queries.thread.get({ threadId });
  }
}
