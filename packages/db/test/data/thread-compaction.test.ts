import { readdirSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { threadScope, turnScope, type PromptInput } from "@bb/domain";
import { describe, expect, it } from "vitest";
import {
  advanceThreadCompaction,
  appendStoredThreadEventInTransaction,
  archiveThread,
  createProject,
  createThread,
  deleteThreadEventSuffixInTransaction,
  listLatestThreadMessageTexts,
  listStoredTimelineWindowEventRows,
  pickThreadToCompact,
  readThreadEventWindow,
  searchThreadsWithPendingInteractionState,
  THREAD_COMPACTION_ARCHIVE_DELAY_MS,
  type ThreadCompactionPosition,
  upsertHost,
} from "../../src/data/index.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { noopNotifier } from "../../src/notifier.js";
import { promptHistoryEntries } from "../../src/schema.js";
import {
  createMigratedConnection,
  readThreadTableRows,
} from "../../src/testing.js";

const longText = Array.from(
  { length: 900 },
  (_, line) => `line ${line} of a prompt: naïve café 🚀 "quoted" \\ back`,
).join("\n");

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "host" });
  const { project } = createProject(db, noopNotifier, {
    name: "Project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/project" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "codex",
    status: "idle",
  });
  const input: PromptInput[] = [
    { type: "text", text: `  ${longText} zebrafish`, mentions: [] },
    { type: "text", text: "hidden walrus", mentions: [], visibility: "agent-only" },
  ];
  db.transaction((tx) => {
    const append = (
      args: Omit<
        Parameters<typeof appendStoredThreadEventInTransaction>[1],
        "threadId" | "environmentId"
      >,
    ) =>
      appendStoredThreadEventInTransaction(tx, {
        ...args,
        environmentId: null,
        threadId: thread.id,
      } as Parameters<typeof appendStoredThreadEventInTransaction>[1]);
    append({
      type: "client/turn/requested",
      scope: threadScope(),
      data: { input, requestId: "creq_1", initiator: "user" },
    } as never);
    append({ type: "turn/started", scope: turnScope("turn-1"), data: {} } as never);
    append({
      type: "item/completed",
      scope: turnScope("turn-1"),
      data: {
        item: {
          type: "commandExecution",
          id: "command-1",
          status: "completed",
          command: "ls",
          cwd: "/tmp",
          aggregatedOutput: longText,
        },
      },
    } as never);
    append({
      type: "item/completed",
      scope: turnScope("turn-1"),
      data: { item: { type: "agentMessage", id: "m1", text: "short okapi reply" } },
    } as never);
  });
  db.insert(promptHistoryEntries)
    .values({
      id: "phist_1",
      createdAt: Date.now(),
      input: JSON.stringify(input.slice(0, 1)),
      projectId: project.id,
      requestSequence: 1,
      scope: "thread",
      threadId: thread.id,
    })
    .run();
  return { db, input, thread };
}

type Fixture = ReturnType<typeof setup>;

function archivedLongAgo({ db, thread }: Fixture): void {
  archiveThread(db, noopNotifier, thread.id);
  db.run(sql`DELETE FROM thread_pruning_work`);
}

function compact({ db, thread }: Fixture, now: number): void {
  let position: ThreadCompactionPosition | null = {
    afterKey: 0,
    step: "prompts",
    threadId: thread.id,
  };
  while (position !== null)
    position = advanceThreadCompaction(db, position, now);
}

function everythingRead({ db, thread }: Fixture) {
  const window = {
    beforeSequence: 100,
    excludeDiagnosticEvents: true,
    excludedTypes: [],
    sequenceStart: 0,
    threadId: thread.id,
  };
  const search = (query: string) =>
    searchThreadsWithPendingInteractionState(db, { limitPerGroup: 5, query })
      .archived.results.map((result) => result.matches);
  return {
    capped: listStoredTimelineWindowEventRows(db, {
      ...window,
      maxInlineOutputChars: 4_000,
    }),
    exported: readThreadEventWindow(db, {
      afterSequence: 0,
      maxBytes: 1e9,
      maxRows: 100,
      threadId: thread.id,
    }),
    full: listStoredTimelineWindowEventRows(db, {
      ...window,
      maxInlineOutputChars: null,
    }),
    messages: listLatestThreadMessageTexts(db, {
      kind: "user_message",
      limit: 5,
      threadId: thread.id,
    }),
    search: ["zebrafish", "okapi", "walrus", "ze"].map(search),
    tables: readThreadTableRows(db, thread.id),
  };
}

describe("archived thread compaction", () => {
  it("stores less and reads back exactly the same", () => {
    const fixture = setup();
    archivedLongAgo(fixture);
    const before = everythingRead(fixture);
    const bytes = () =>
      fixture.db.get<{ bytes: number }>(
        sql`SELECT (SELECT sum(octet_length(data)) FROM events)
          + (SELECT coalesce(sum(octet_length(payload)), 0) FROM event_payloads) AS bytes`,
      )?.bytes ?? 0;
    const bytesBefore = bytes();

    compact(fixture, Date.now());

    expect(everythingRead(fixture)).toEqual(before);
    expect(bytes()).toBeLessThan(bytesBefore / 4);
    expect(before.search.map((results) => results.length)).toEqual([1, 1, 0, 1]);
    expect(before.tables).toContainEqual(
      expect.objectContaining({
        values: expect.objectContaining({
          input: JSON.stringify(fixture.input.slice(0, 1)),
        }),
      }),
    );
    const payloads = fixture.db.get<{ n: number }>(
      sql`SELECT count(*) AS n FROM event_payloads`,
    );
    expect(payloads?.n).toBe(2);
  });

  it("stores a provider prompt repeated across events once", () => {
    const fixture = setup();
    const { db, thread } = fixture;
    const words = Array.from({ length: 6_000 }, (_, word) =>
      ((word * 2_654_435_761) >>> 0).toString(36),
    ).join(" ");
    const prompts = ["message_start", "message_end"].map((kind) => ({
      type: "provider/unhandled",
      scope: threadScope(),
      environmentId: null,
      threadId: thread.id,
      data: {
        providerId: "pi",
        rawType: `sdk/${kind}`,
        rawEvent: { method: "sdk/message", role: "system", words },
      },
    }));
    db.transaction((tx) => {
      for (const prompt of prompts)
        appendStoredThreadEventInTransaction(tx, prompt as never);
    });
    archivedLongAgo(fixture);
    const before = everythingRead(fixture);

    compact(fixture, Date.now());

    expect(everythingRead(fixture)).toEqual(before);
    const stored = db.get<{ dictionaries: number; smallest: number }>(sql`
      SELECT (SELECT count(*) FROM event_payload_dictionaries) AS dictionaries,
        (SELECT min(octet_length(payload)) FROM event_payloads
          WHERE dictionary_id IS NOT NULL) AS smallest`);
    expect(stored?.dictionaries).toBe(1);
    expect(stored?.smallest).toBeLessThan(1_000);
  });

  it("keeps a copy that its event no longer matches", () => {
    const fixture = setup();
    archivedLongAgo(fixture);
    fixture.db.run(sql`UPDATE prompt_history_entries SET input = '[1]'`);
    fixture.db.run(sql`UPDATE thread_search_segments
      SET text = 'edited capybara' WHERE source_kind = 'assistant_message'`);

    compact(fixture, Date.now());

    const { tables } = everythingRead(fixture);
    expect(tables).toContainEqual(
      expect.objectContaining({
        values: expect.objectContaining({ input: "[1]" }),
      }),
    );
    expect(tables).toContainEqual(
      expect.objectContaining({
        values: expect.objectContaining({ text: "edited capybara" }),
      }),
    );
  });

  it("waits out the archive delay and pending pruning, skips hidden threads, then runs once", () => {
    const fixture = setup();
    const { db, thread } = fixture;
    const pick = (now: number) =>
      pickThreadToCompact(db, { excludedThreadIds: new Set(), now });
    const later = () => Date.now() + THREAD_COMPACTION_ARCHIVE_DELAY_MS + 1;
    expect(pick(later())).toBeNull();
    archiveThread(db, noopNotifier, thread.id);
    expect(pick(later())).toBeNull();
    db.run(sql`DELETE FROM thread_pruning_work`);
    expect(pick(Date.now())).toBeNull();
    db.run(sql`UPDATE threads SET visibility = 'hidden'`);
    expect(pick(later())).toBeNull();
    db.run(sql`UPDATE threads SET visibility = 'visible'`);
    expect(pick(later())).toBe(thread.id);

    compact(fixture, later());

    expect(pick(later())).toBeNull();
  });

  it("drops the payloads and index entries of deleted events", () => {
    const fixture = setup();
    archivedLongAgo(fixture);
    compact(fixture, Date.now());

    fixture.db.transaction((tx) =>
      deleteThreadEventSuffixInTransaction(tx, {
        cutoffSequence: 1,
        oldMaxSequence: 100,
        threadId: fixture.thread.id,
      }),
    );

    const count = (table: string) =>
      fixture.db.get<{ n: number }>(
        sql`SELECT count(*) AS n FROM ${sql.raw(table)}`,
      )?.n;
    expect(count("event_payloads")).toBe(0);
    expect(
      count("thread_search_segments_fts('zebrafish')"),
    ).toBe(0);
  });

  it("reads whole events only through the unpacking expression", () => {
    const dir = new URL("../../src/data/", import.meta.url);
    const direct = readdirSync(dir).filter((file) =>
      /\bdata: (?:sql<string>`\$\{events\.data\}`|events\.data)\b/u.test(
        readFileSync(new URL(file, dir), "utf8"),
      ),
    );
    expect(direct).toEqual([]);
  });
});
