import { z } from "zod";
import {
  itemSectionSchema,
  listenerStatusSchema,
  revisionKindSchema,
  scriptSourceSchema,
  updatesModeSchema,
  type DesiredListener,
  type ItemCounts,
  type ItemSection,
  type ItemView,
  type ListenerStatus,
  type OutboxItem,
  type RevisionKind,
  type RevisionView,
  type ScriptSource,
  type UpdatesMode,
} from "./contract.ts";

export const MIGRATIONS = [
  `CREATE TABLE listeners (
     thread_id TEXT PRIMARY KEY,
     description TEXT NOT NULL,
     host_id TEXT NOT NULL,
     source_json TEXT NOT NULL,
     interpreter_json TEXT,
     args_json TEXT NOT NULL,
     cwd TEXT,
     debounce_ms INTEGER NOT NULL,
     revision INTEGER NOT NULL,
     enabled INTEGER NOT NULL,
     ack_epoch TEXT,
     ack_seq INTEGER NOT NULL DEFAULT 0,
     status_json TEXT,
     status_at INTEGER,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     thread_id TEXT NOT NULL,
     source_key TEXT NOT NULL,
     external_id TEXT,
     text TEXT NOT NULL,
     occurred_at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     wake_id INTEGER
   );
   CREATE UNIQUE INDEX events_source_key ON events(thread_id, source_key);
   CREATE UNIQUE INDEX events_external_id ON events(thread_id, external_id) WHERE external_id IS NOT NULL;
   CREATE INDEX events_thread ON events(thread_id, wake_id, id);
   CREATE TABLE wakes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     thread_id TEXT NOT NULL,
     sent_at INTEGER NOT NULL,
     event_count INTEGER NOT NULL,
     was_unread INTEGER NOT NULL,
     started_at INTEGER,
     quiet INTEGER NOT NULL DEFAULT 0,
     settled_at INTEGER
   );
   CREATE INDEX wakes_thread ON wakes(thread_id, id);
   CREATE TABLE setup_threads (
     setup_thread_id TEXT PRIMARY KEY,
     target_thread_id TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX setup_threads_target ON setup_threads(target_thread_id, created_at);
   CREATE TABLE hosts_seen (host_id TEXT PRIMARY KEY);`,
  `CREATE TABLE briefs (thread_id TEXT PRIMARY KEY, markdown TEXT NOT NULL, updated_at INTEGER NOT NULL);
   ALTER TABLE wakes ADD COLUMN attention INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE wakes DROP COLUMN quiet;`,
  `CREATE TABLE brief_versions (
     thread_id TEXT NOT NULL,
     version INTEGER NOT NULL,
     markdown TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (thread_id, version)
   );
   INSERT INTO brief_versions (thread_id, version, markdown, created_at) SELECT thread_id, 1, markdown, updated_at FROM briefs;
   DROP TABLE briefs;
   CREATE TABLE brief_seen (thread_id TEXT PRIMARY KEY, version INTEGER NOT NULL);`,
  `CREATE TABLE items (
     thread_id TEXT NOT NULL,
     item_key TEXT NOT NULL,
     section TEXT NOT NULL,
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     revision INTEGER NOT NULL,
     seen_revision INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     closed_at INTEGER,
     PRIMARY KEY (thread_id, item_key)
   );
   CREATE INDEX items_by_state ON items(thread_id, closed_at);
   CREATE TABLE item_revisions (
     thread_id TEXT NOT NULL,
     item_key TEXT NOT NULL,
     revision INTEGER NOT NULL,
     kind TEXT NOT NULL,
     section TEXT NOT NULL,
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     note TEXT,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (thread_id, item_key, revision)
   );
   CREATE TABLE legacy_briefs (thread_id TEXT PRIMARY KEY, markdown TEXT NOT NULL, seen INTEGER NOT NULL);
   INSERT INTO legacy_briefs (thread_id, markdown, seen)
     SELECT b.thread_id, b.markdown,
       COALESCE((SELECT s.version >= b.version FROM brief_seen s WHERE s.thread_id = b.thread_id), 0)
     FROM brief_versions b
     WHERE b.version = (SELECT MAX(version) FROM brief_versions WHERE thread_id = b.thread_id);
   DROP TABLE brief_versions;
   DROP TABLE brief_seen;`,
  `ALTER TABLE listeners ADD COLUMN updates TEXT NOT NULL DEFAULT 'chat';
   ALTER TABLE listeners ADD COLUMN steer INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE wakes ADD COLUMN steered INTEGER NOT NULL DEFAULT 0;`,
];

export const EVENT_RETENTION = 500;
export const REVISION_RETENTION = 100;
export const ARCHIVE_RETENTION = 300;

interface Statement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqlDb {
  prepare(sql: string): Statement;
  exec(sql: string): unknown;
}

export interface Listener {
  threadId: string;
  description: string;
  hostId: string;
  source: ScriptSource;
  interpreter: string[] | null;
  args: string[];
  cwd: string | null;
  debounceMs: number;
  updates: UpdatesMode;
  steer: boolean;
  revision: number;
  enabled: boolean;
  ackEpoch: string | null;
  ackSeq: number;
  status: ListenerStatus | null;
  statusAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ListenerInput {
  threadId: string;
  description: string;
  hostId: string;
  source: ScriptSource;
  interpreter: string[] | null;
  args: string[];
  cwd: string | null;
  debounceMs: number;
}

export interface ListenerSettings {
  updates?: UpdatesMode;
  steer?: boolean;
  debounceMs?: number;
}

export interface StoredEvent {
  id: number;
  text: string;
  occurredAt: number;
  receivedAt: number;
  wakeId: number | null;
}

export interface ItemChange {
  op: "set" | "close";
  key: string;
  section?: ItemSection;
  title?: string;
  body?: string;
  note?: string;
}

export type ItemOutcome = RevisionKind | "unchanged";

export interface ItemResult {
  key: string;
  outcome: ItemOutcome;
  revision: number;
}

export interface NewItem {
  key: string;
  section: ItemSection;
  title: string;
  body: string;
}

export class ItemChangeError extends Error {}

export interface Wake {
  id: number;
  threadId: string;
  sentAt: number;
  eventCount: number;
  wasUnread: boolean;
  startedAt: number | null;
  attention: boolean;
  steered: boolean;
  settledAt: number | null;
}

export interface SettledWake extends Wake {
  joinedOnly: boolean;
}

const listenerRowSchema = z.object({
  thread_id: z.string(),
  description: z.string(),
  host_id: z.string(),
  source_json: z.string(),
  interpreter_json: z.string().nullable(),
  args_json: z.string(),
  cwd: z.string().nullable(),
  debounce_ms: z.number(),
  updates: updatesModeSchema,
  steer: z.number(),
  revision: z.number(),
  enabled: z.number(),
  ack_epoch: z.string().nullable(),
  ack_seq: z.number(),
  status_json: z.string().nullable(),
  status_at: z.number().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});

const eventRowSchema = z.object({
  id: z.number(),
  text: z.string(),
  occurred_at: z.number(),
  received_at: z.number(),
  wake_id: z.number().nullable(),
});

const wakeRowSchema = z.object({
  id: z.number(),
  thread_id: z.string(),
  sent_at: z.number(),
  event_count: z.number(),
  was_unread: z.number(),
  started_at: z.number().nullable(),
  attention: z.number(),
  steered: z.number(),
  settled_at: z.number().nullable(),
});

const stringArray = z.array(z.string());

function toListener(raw: unknown): Listener {
  const row = listenerRowSchema.parse(raw);
  let status: ListenerStatus | null = null;
  if (row.status_json) {
    const parsed = listenerStatusSchema.safeParse(JSON.parse(row.status_json));
    status = parsed.success ? parsed.data : null;
  }
  return {
    threadId: row.thread_id,
    description: row.description,
    hostId: row.host_id,
    source: scriptSourceSchema.parse(JSON.parse(row.source_json)),
    interpreter: row.interpreter_json ? stringArray.parse(JSON.parse(row.interpreter_json)) : null,
    args: stringArray.parse(JSON.parse(row.args_json)),
    cwd: row.cwd,
    debounceMs: row.debounce_ms,
    updates: row.updates,
    steer: row.steer === 1,
    revision: row.revision,
    enabled: row.enabled === 1,
    ackEpoch: row.ack_epoch,
    ackSeq: row.ack_seq,
    status,
    statusAt: row.status_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const itemRowSchema = z.object({
  item_key: z.string(),
  section: itemSectionSchema,
  title: z.string(),
  body: z.string(),
  revision: z.number(),
  seen_revision: z.number(),
  kind: revisionKindSchema,
  note: z.string().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
  closed_at: z.number().nullable(),
});

function toItem(raw: unknown): ItemView {
  const row = itemRowSchema.parse(raw);
  return {
    key: row.item_key,
    section: row.section,
    title: row.title,
    body: row.body,
    revision: row.revision,
    seenRevision: row.seen_revision,
    kind: row.kind,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  };
}

const revisionRowSchema = z.object({
  revision: z.number(),
  kind: revisionKindSchema,
  section: itemSectionSchema,
  title: z.string(),
  body: z.string(),
  note: z.string().nullable(),
  created_at: z.number(),
});

function toRevision(raw: unknown): RevisionView {
  const row = revisionRowSchema.parse(raw);
  return {
    revision: row.revision,
    kind: row.kind,
    section: row.section,
    title: row.title,
    body: row.body,
    note: row.note,
    at: row.created_at,
  };
}

const ITEM_SELECT = `SELECT i.item_key, i.section, i.title, i.body, i.revision, i.seen_revision, r.kind, r.note,
    i.created_at, i.updated_at, i.closed_at
  FROM items i JOIN item_revisions r
    ON r.thread_id = i.thread_id AND r.item_key = i.item_key AND r.revision = i.revision`;

function toEvent(raw: unknown): StoredEvent {
  const row = eventRowSchema.parse(raw);
  return { id: row.id, text: row.text, occurredAt: row.occurred_at, receivedAt: row.received_at, wakeId: row.wake_id };
}

function toWake(raw: unknown): Wake {
  const row = wakeRowSchema.parse(raw);
  return {
    id: row.id,
    threadId: row.thread_id,
    sentAt: row.sent_at,
    eventCount: row.event_count,
    wasUnread: row.was_unread === 1,
    startedAt: row.started_at,
    attention: row.attention === 1,
    steered: row.steered === 1,
    settledAt: row.settled_at,
  };
}

export function desiredOf(listener: Listener): DesiredListener {
  return {
    threadId: listener.threadId,
    revision: listener.revision,
    source: listener.source,
    interpreter: listener.interpreter,
    args: listener.args,
    cwd: listener.cwd,
  };
}

export function createStore(db: SqlDb) {
  const transaction = <T>(fn: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const getListener = (threadId: string): Listener | null => {
    const row = db.prepare("SELECT * FROM listeners WHERE thread_id = ?").get(threadId);
    return row ? toListener(row) : null;
  };

  const insertRevision = (
    threadId: string,
    key: string,
    revision: number,
    kind: RevisionKind,
    fields: { section: ItemSection; title: string; body: string },
    note: string | null,
    now: number,
  ) => {
    db.prepare(
      `INSERT INTO item_revisions (thread_id, item_key, revision, kind, section, title, body, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(threadId, key, revision, kind, fields.section, fields.title, fields.body, note, now);
  };

  const readItem = (threadId: string, key: string): ItemView | null => {
    const row = db.prepare(`${ITEM_SELECT} WHERE i.thread_id = ? AND i.item_key = ?`).get(threadId, key);
    return row ? toItem(row) : null;
  };

  const applyItemChange = (threadId: string, change: ItemChange, now: number): ItemResult => {
    const existing = readItem(threadId, change.key);
    const note = change.note?.trim() || null;
    if (change.op === "close") {
      if (!existing) throw new ItemChangeError(`There is no item "${change.key}" to close.`);
      if (existing.closedAt !== null) return { key: change.key, outcome: "unchanged", revision: existing.revision };
      if (!note) throw new ItemChangeError(`Closing "${change.key}" needs a note saying why.`);
      const revision = existing.revision + 1;
      insertRevision(threadId, change.key, revision, "closed", existing, note, now);
      db.prepare("UPDATE items SET revision = ?, updated_at = ?, closed_at = ? WHERE thread_id = ? AND item_key = ?")
        .run(revision, now, now, threadId, change.key);
      return { key: change.key, outcome: "closed", revision };
    }
    if (!existing) {
      const title = change.title?.trim();
      if (!change.section || !title) throw new ItemChangeError(`"${change.key}" is a new item, so it needs section and title.`);
      const fields = { section: change.section, title, body: change.body?.trim() ?? "" };
      insertRevision(threadId, change.key, 1, "created", fields, note, now);
      db.prepare(
        `INSERT INTO items (thread_id, item_key, section, title, body, revision, seen_revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)`,
      ).run(threadId, change.key, fields.section, fields.title, fields.body, now, now);
      return { key: change.key, outcome: "created", revision: 1 };
    }
    const fields = {
      section: change.section ?? existing.section,
      title: change.title?.trim() || existing.title,
      body: change.body === undefined ? existing.body : change.body.trim(),
    };
    const reopening = existing.closedAt !== null;
    const same = fields.section === existing.section && fields.title === existing.title && fields.body === existing.body;
    if (same && !reopening) return { key: change.key, outcome: "unchanged", revision: existing.revision };
    if (!note) throw new ItemChangeError(`Changing "${change.key}" needs a note: one line saying what changed.`);
    const revision = existing.revision + 1;
    const kind: RevisionKind = reopening ? "reopened" : "updated";
    insertRevision(threadId, change.key, revision, kind, fields, note, now);
    db.prepare(
      `UPDATE items SET section = ?, title = ?, body = ?, revision = ?, updated_at = ?, closed_at = NULL
       WHERE thread_id = ? AND item_key = ?`,
    ).run(fields.section, fields.title, fields.body, revision, now, threadId, change.key);
    return { key: change.key, outcome: kind, revision };
  };

  const pruneArchive = (threadId: string) => {
    const stale = z.array(z.object({ item_key: z.string() })).parse(db.prepare(
      `SELECT item_key FROM items WHERE thread_id = ? AND closed_at IS NOT NULL
       ORDER BY closed_at DESC, item_key LIMIT -1 OFFSET ${ARCHIVE_RETENTION}`,
    ).all(threadId));
    for (const { item_key: key } of stale) {
      db.prepare("DELETE FROM item_revisions WHERE thread_id = ? AND item_key = ?").run(threadId, key);
      db.prepare("DELETE FROM items WHERE thread_id = ? AND item_key = ?").run(threadId, key);
    }
  };

  return {
    getListener,

    listListeners(): Listener[] {
      return db.prepare("SELECT * FROM listeners ORDER BY created_at").all().map(toListener);
    },

    upsertListener(input: ListenerInput, now: number): Listener {
      const existing = getListener(input.threadId);
      const values = [
        input.description,
        input.hostId,
        JSON.stringify(input.source),
        input.interpreter ? JSON.stringify(input.interpreter) : null,
        JSON.stringify(input.args),
        input.cwd,
        input.debounceMs,
      ];
      if (existing) {
        db.prepare(
          `UPDATE listeners SET description = ?, host_id = ?, source_json = ?, interpreter_json = ?, args_json = ?,
             cwd = ?, debounce_ms = ?, revision = revision + 1, enabled = 1, status_json = NULL, status_at = NULL,
             updated_at = ? WHERE thread_id = ?`,
        ).run(...values, now, input.threadId);
      } else {
        db.prepare(
          `INSERT INTO listeners (description, host_id, source_json, interpreter_json, args_json, cwd, debounce_ms,
             thread_id, revision, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
        ).run(...values, input.threadId, now, now);
      }
      db.prepare("INSERT OR IGNORE INTO hosts_seen (host_id) VALUES (?)").run(input.hostId);
      return getListener(input.threadId) as Listener;
    },

    configure(threadId: string, settings: ListenerSettings, now: number): boolean {
      const result = db.prepare(
        `UPDATE listeners SET updates = COALESCE(?, updates), steer = COALESCE(?, steer),
           debounce_ms = COALESCE(?, debounce_ms), updated_at = ? WHERE thread_id = ?`,
      ).run(
        settings.updates ?? null,
        settings.steer === undefined ? null : Number(settings.steer),
        settings.debounceMs ?? null,
        now,
        threadId,
      );
      return Number(result.changes) > 0;
    },

    setEnabled(threadId: string, enabled: boolean, now: number): boolean {
      const result = db
        .prepare("UPDATE listeners SET enabled = ?, status_json = NULL, status_at = NULL, updated_at = ? WHERE thread_id = ?")
        .run(enabled ? 1 : 0, now, threadId);
      return Number(result.changes) > 0;
    },

    removeListener(threadId: string): boolean {
      return transaction(() => {
        const result = db.prepare("DELETE FROM listeners WHERE thread_id = ?").run(threadId);
        db.prepare("DELETE FROM events WHERE thread_id = ?").run(threadId);
        db.prepare("DELETE FROM wakes WHERE thread_id = ?").run(threadId);
        db.prepare("DELETE FROM items WHERE thread_id = ?").run(threadId);
        db.prepare("DELETE FROM item_revisions WHERE thread_id = ?").run(threadId);
        db.prepare("DELETE FROM legacy_briefs WHERE thread_id = ?").run(threadId);
        return Number(result.changes) > 0;
      });
    },

    seenHosts(): string[] {
      return z.array(z.object({ host_id: z.string() })).parse(db.prepare("SELECT host_id FROM hosts_seen").all())
        .map((row) => row.host_id);
    },

    forgetHost(hostId: string) {
      db.prepare("DELETE FROM hosts_seen WHERE host_id = ?").run(hostId);
    },

    saveStatus(threadId: string, status: ListenerStatus | null, now: number) {
      db.prepare("UPDATE listeners SET status_json = ?, status_at = ? WHERE thread_id = ?")
        .run(status ? JSON.stringify(status) : null, now, threadId);
    },

    ingest(threadId: string, epoch: string, items: readonly OutboxItem[], now: number): number {
      if (items.length === 0) return 0;
      return transaction(() => {
        let inserted = 0;
        const insert = db.prepare(
          `INSERT OR IGNORE INTO events (thread_id, source_key, external_id, text, occurred_at, received_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const item of items) {
          inserted += Number(insert.run(threadId, `${epoch}:${item.seq}`, item.id, item.text, item.at, now).changes);
        }
        const maxSeq = Math.max(...items.map((item) => item.seq));
        db.prepare("UPDATE listeners SET ack_epoch = ?, ack_seq = ? WHERE thread_id = ?").run(epoch, maxSeq, threadId);
        db.prepare(
          `DELETE FROM events WHERE thread_id = ? AND wake_id IS NOT NULL AND id NOT IN
             (SELECT id FROM events WHERE thread_id = ? ORDER BY id DESC LIMIT ${EVENT_RETENTION})`,
        ).run(threadId, threadId);
        return inserted;
      });
    },

    pendingEvents(threadId: string): StoredEvent[] {
      return db.prepare("SELECT * FROM events WHERE thread_id = ? AND wake_id IS NULL ORDER BY id").all(threadId).map(toEvent);
    },

    threadsWithPendingEvents(): string[] {
      return z.array(z.object({ thread_id: z.string() }))
        .parse(db.prepare(
          `SELECT DISTINCT e.thread_id FROM events e JOIN listeners l ON l.thread_id = e.thread_id
           WHERE e.wake_id IS NULL AND l.enabled = 1`,
        ).all())
        .map((row) => row.thread_id);
    },

    recentEvents(threadId: string, limit: number): StoredEvent[] {
      return db.prepare("SELECT * FROM events WHERE thread_id = ? ORDER BY id DESC LIMIT ?").all(threadId, limit).map(toEvent);
    },

    lastEventAt(threadId: string): number | null {
      const row = z.object({ at: z.number().nullable() })
        .parse(db.prepare("SELECT MAX(occurred_at) AS at FROM events WHERE thread_id = ?").get(threadId));
      return row.at;
    },

    openWake(threadId: string): Wake | null {
      const row = db.prepare("SELECT * FROM wakes WHERE thread_id = ? AND settled_at IS NULL ORDER BY id DESC LIMIT 1").get(threadId);
      return row ? toWake(row) : null;
    },

    lastWake(threadId: string): Wake | null {
      const row = db.prepare("SELECT * FROM wakes WHERE thread_id = ? ORDER BY id DESC LIMIT 1").get(threadId);
      return row ? toWake(row) : null;
    },

    createWake(
      threadId: string,
      eventIds: readonly number[],
      wasUnread: boolean,
      now: number,
      options: { steered: boolean } = { steered: false },
    ): Wake {
      return transaction(() => {
        const result = db
          .prepare("INSERT INTO wakes (thread_id, sent_at, event_count, was_unread, steered, started_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(threadId, now, eventIds.length, wasUnread ? 1 : 0, options.steered ? 1 : 0, options.steered ? now : null);
        const wakeId = Number(result.lastInsertRowid);
        const mark = db.prepare("UPDATE events SET wake_id = ? WHERE id = ? AND thread_id = ?");
        for (const id of eventIds) mark.run(wakeId, id, threadId);
        return toWake(db.prepare("SELECT * FROM wakes WHERE id = ?").get(wakeId));
      });
    },

    discardWake(wakeId: number) {
      transaction(() => {
        db.prepare("UPDATE events SET wake_id = NULL WHERE wake_id = ?").run(wakeId);
        db.prepare("DELETE FROM wakes WHERE id = ?").run(wakeId);
      });
    },

    markWakeStarted(threadId: string, now: number) {
      db.prepare("UPDATE wakes SET started_at = ? WHERE thread_id = ? AND settled_at IS NULL AND started_at IS NULL")
        .run(now, threadId);
    },

    markAttention(threadId: string): boolean {
      const result = db
        .prepare("UPDATE wakes SET attention = 1 WHERE thread_id = ? AND settled_at IS NULL AND started_at IS NOT NULL")
        .run(threadId);
      return Number(result.changes) > 0;
    },

    getItem: readItem,

    openItems(threadId: string): ItemView[] {
      return db.prepare(`${ITEM_SELECT} WHERE i.thread_id = ? AND i.closed_at IS NULL ORDER BY i.updated_at DESC, i.item_key`)
        .all(threadId).map(toItem);
    },

    closedItems(threadId: string, options: { unseenOnly: boolean; limit: number }): ItemView[] {
      return db.prepare(
        `${ITEM_SELECT} WHERE i.thread_id = ? AND i.closed_at IS NOT NULL
         ${options.unseenOnly ? "AND i.seen_revision < i.revision" : ""} ORDER BY i.closed_at DESC, i.item_key LIMIT ?`,
      ).all(threadId, options.limit).map(toItem);
    },

    itemCounts(threadId: string): ItemCounts & { archived: number } {
      const row = z.object({
        open: z.number().nullable(),
        added: z.number().nullable(),
        updated: z.number().nullable(),
        closed: z.number().nullable(),
        archived: z.number().nullable(),
      }).parse(db.prepare(
        `SELECT
           SUM(closed_at IS NULL) AS open,
           SUM(closed_at IS NULL AND seen_revision = 0) AS added,
           SUM(closed_at IS NULL AND seen_revision > 0 AND seen_revision < revision) AS updated,
           SUM(closed_at IS NOT NULL AND seen_revision < revision) AS closed,
           SUM(closed_at IS NOT NULL) AS archived
         FROM items WHERE thread_id = ?`,
      ).get(threadId));
      return {
        open: row.open ?? 0,
        new: row.added ?? 0,
        updated: row.updated ?? 0,
        closed: row.closed ?? 0,
        archived: row.archived ?? 0,
      };
    },

    itemHistory(threadId: string, key: string): RevisionView[] {
      return db.prepare("SELECT * FROM item_revisions WHERE thread_id = ? AND item_key = ? ORDER BY revision DESC")
        .all(threadId, key).map(toRevision);
    },

    applyItemChanges(threadId: string, changes: readonly ItemChange[], now: number): ItemResult[] {
      return transaction(() => {
        const results = changes.map((change) => applyItemChange(threadId, change, now));
        for (const result of results) {
          if (result.outcome === "unchanged") continue;
          db.prepare("DELETE FROM item_revisions WHERE thread_id = ? AND item_key = ? AND revision <= ?")
            .run(threadId, result.key, result.revision - REVISION_RETENTION);
        }
        pruneArchive(threadId);
        return results;
      });
    },

    markItemsSeen(threadId: string, seen: ReadonlyArray<{ key: string; revision: number }>) {
      const update = db.prepare(
        "UPDATE items SET seen_revision = MAX(seen_revision, MIN(?, revision)) WHERE thread_id = ? AND item_key = ?",
      );
      transaction(() => {
        for (const item of seen) update.run(item.revision, threadId, item.key);
      });
    },

    legacyBriefs(): Array<{ threadId: string; markdown: string; seen: boolean }> {
      return z.array(z.object({ thread_id: z.string(), markdown: z.string(), seen: z.number() }))
        .parse(db.prepare("SELECT thread_id, markdown, seen FROM legacy_briefs").all())
        .map((row) => ({ threadId: row.thread_id, markdown: row.markdown, seen: row.seen === 1 }));
    },

    convertLegacyBrief(threadId: string, items: readonly NewItem[], seen: boolean, now: number) {
      transaction(() => {
        const existing = z.object({ count: z.number() })
          .parse(db.prepare("SELECT COUNT(*) AS count FROM items WHERE thread_id = ?").get(threadId)).count;
        if (existing === 0) {
          for (const item of items) {
            insertRevision(threadId, item.key, 1, "created", item, null, now);
            db.prepare(
              `INSERT INTO items (thread_id, item_key, section, title, body, revision, seen_revision, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
            ).run(threadId, item.key, item.section, item.title, item.body, seen ? 1 : 0, now, now);
          }
        }
        db.prepare("DELETE FROM legacy_briefs WHERE thread_id = ?").run(threadId);
      });
    },

    settleWake(threadId: string, now: number, options: { requireStarted: boolean }): SettledWake | null {
      const open = db
        .prepare(
          `SELECT * FROM wakes WHERE thread_id = ? AND settled_at IS NULL
           ${options.requireStarted ? "AND started_at IS NOT NULL" : ""} ORDER BY id`,
        )
        .all(threadId)
        .map(toWake);
      const [first] = open;
      if (!first) return null;
      const wake = open.find((item) => !item.steered) ?? first;
      db.prepare("UPDATE wakes SET settled_at = ? WHERE thread_id = ? AND settled_at IS NULL").run(now, threadId);
      return {
        ...wake,
        attention: open.some((item) => item.attention),
        settledAt: now,
        joinedOnly: wake.steered,
      };
    },

    addSetupThread(setupThreadId: string, targetThreadId: string, now: number) {
      db.prepare("INSERT OR REPLACE INTO setup_threads (setup_thread_id, target_thread_id, created_at) VALUES (?, ?, ?)")
        .run(setupThreadId, targetThreadId, now);
    },

    setupThreadsFor(targetThreadId: string): string[] {
      return z.array(z.object({ setup_thread_id: z.string() }))
        .parse(db.prepare("SELECT setup_thread_id FROM setup_threads WHERE target_thread_id = ? ORDER BY created_at DESC")
          .all(targetThreadId))
        .map((row) => row.setup_thread_id);
    },

    setupTarget(setupThreadId: string): string | null {
      const row = db.prepare("SELECT target_thread_id FROM setup_threads WHERE setup_thread_id = ?").get(setupThreadId);
      return row ? z.object({ target_thread_id: z.string() }).parse(row).target_thread_id : null;
    },

    removeSetupThread(setupThreadId: string) {
      db.prepare("DELETE FROM setup_threads WHERE setup_thread_id = ?").run(setupThreadId);
    },

    removeSetupThreadsFor(targetThreadId: string) {
      db.prepare("DELETE FROM setup_threads WHERE target_thread_id = ?").run(targetThreadId);
    },
  };
}

export type Store = ReturnType<typeof createStore>;
