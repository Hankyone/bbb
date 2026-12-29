import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { deliveryMode, dueAt, formatWake, isDue, isUnread, maxWaitMs } from "./delivery.ts";
import { diffWords, plainText } from "./diff.ts";
import { splitBrief } from "./legacy.ts";
import { ItemChangeError, MIGRATIONS, REVISION_RETENTION, createStore, type ListenerInput, type SqlDb } from "./store.ts";

function openStore() {
  const db = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  return createStore(db as unknown as SqlDb);
}

const input: ListenerInput = {
  threadId: "thr_a",
  description: "Orchestra messages",
  hostId: "host_win",
  source: { kind: "copy", name: "listen.mjs", content: "console.log(1)" },
  interpreter: null,
  args: [],
  cwd: null,
  debounceMs: 10_000,
};

const item = (seq: number, text: string, id: string | null = null) => ({ seq, at: 1000 + seq, id, text });

test("replaying an outbox or repeating an event id does not create duplicate events", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  assert.equal(store.ingest("thr_a", "e1", [item(1, "hello", "m1"), item(2, "world")], 5), 2);
  assert.equal(store.ingest("thr_a", "e1", [item(1, "hello", "m1"), item(2, "world")], 6), 0);
  assert.equal(store.ingest("thr_a", "e2", [item(1, "hello again", "m1"), item(2, "new")], 7), 1);
  assert.deepEqual(store.pendingEvents("thr_a").map((event) => event.text), ["hello", "world", "new"]);
  const listener = store.getListener("thr_a");
  assert.equal(listener?.ackEpoch, "e2");
  assert.equal(listener?.ackSeq, 2);
});

test("replacing a listener bumps its revision and re-enables it", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.setEnabled("thr_a", false, 2);
  const replaced = store.upsertListener({ ...input, description: "Changed" }, 3);
  assert.equal(replaced.revision, 2);
  assert.equal(replaced.enabled, true);
  assert.equal(replaced.description, "Changed");
  assert.deepEqual(store.seenHosts(), ["host_win"]);
});

test("a wake only takes attention once its turn has started, and settles on idle", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.ingest("thr_a", "e1", [item(1, "one"), item(2, "two")], 5);
  const wake = store.createWake("thr_a", store.pendingEvents("thr_a").map((event) => event.id), true, 10);
  assert.equal(wake.eventCount, 2);
  assert.deepEqual(store.pendingEvents("thr_a"), []);
  assert.deepEqual(store.threadsWithPendingEvents(), []);

  assert.equal(store.markAttention("thr_a"), false);
  assert.equal(store.settleWake("thr_a", 11, { requireStarted: true }), null);
  store.markWakeStarted("thr_a", 12);
  assert.equal(store.markAttention("thr_a"), true);
  const settled = store.settleWake("thr_a", 13, { requireStarted: true });
  assert.equal(settled?.attention, true);
  assert.equal(settled?.wasUnread, true);
  assert.equal(store.openWake("thr_a"), null);
  assert.equal(store.markAttention("thr_a"), false);
});

test("a wake that nobody flags stays quiet", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.ingest("thr_a", "e1", [item(1, "one")], 5);
  store.createWake("thr_a", store.pendingEvents("thr_a").map((event) => event.id), false, 10);
  store.markWakeStarted("thr_a", 11);
  assert.equal(store.settleWake("thr_a", 12, { requireStarted: true })?.attention, false);
});

test("an item keeps its own history as it is added, updated, closed and reopened", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  const add = { op: "set", key: "harbor", section: "needs-you", title: "Apply to the Harbor grant?", body: "Sam asks." } as const;
  assert.deepEqual(store.applyItemChanges("thr_a", [add], 10), [{ key: "harbor", outcome: "created", revision: 1 }]);
  assert.deepEqual(store.applyItemChanges("thr_a", [{ op: "set", key: "harbor", body: "Sam asks." }], 11), [
    { key: "harbor", outcome: "unchanged", revision: 1 },
  ]);
  store.applyItemChanges("thr_a", [{ op: "set", key: "harbor", body: "Sam asks. Deadline Friday.", note: "Deadline set" }], 12);
  store.applyItemChanges("thr_a", [{ op: "set", key: "harbor", section: "worth-knowing", note: "You decided to apply" }], 13);
  store.applyItemChanges("thr_a", [{ op: "close", key: "harbor", note: "Application sent" }], 14);
  assert.deepEqual(store.openItems("thr_a"), []);
  assert.deepEqual(store.closedItems("thr_a", { unseenOnly: false, limit: 10 }).map((item) => [item.key, item.kind, item.note]), [
    ["harbor", "closed", "Application sent"],
  ]);
  store.applyItemChanges("thr_a", [{ op: "set", key: "harbor", body: "They asked for more detail.", note: "Fund replied" }], 15);
  const reopened = store.getItem("thr_a", "harbor");
  assert.equal(reopened?.closedAt, null);
  assert.equal(reopened?.section, "worth-knowing");
  assert.equal(reopened?.title, "Apply to the Harbor grant?");
  assert.deepEqual(store.itemHistory("thr_a", "harbor").map((revision) => [revision.revision, revision.kind, revision.note, revision.body]), [
    [5, "reopened", "Fund replied", "They asked for more detail."],
    [4, "closed", "Application sent", "Sam asks. Deadline Friday."],
    [3, "updated", "You decided to apply", "Sam asks. Deadline Friday."],
    [2, "updated", "Deadline set", "Sam asks. Deadline Friday."],
    [1, "created", null, "Sam asks."],
  ]);
});

test("a bad change saves nothing from its batch", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.applyItemChanges("thr_a", [{ op: "set", key: "a", section: "needs-you", title: "A", body: "one" }], 10);
  const attempts = [
    [{ op: "set", key: "b", section: "needs-you", title: "B" }, { op: "set", key: "a", body: "two" }],
    [{ op: "set", key: "b", section: "needs-you", title: "B" }, { op: "close", key: "a" }],
    [{ op: "set", key: "b", section: "needs-you", title: "B" }, { op: "set", key: "c", title: "No section" }],
    [{ op: "set", key: "b", section: "needs-you", title: "B" }, { op: "close", key: "missing", note: "gone" }],
  ] as const;
  for (const changes of attempts) assert.throws(() => store.applyItemChanges("thr_a", changes, 11), ItemChangeError);
  assert.deepEqual(store.openItems("thr_a").map((item) => [item.key, item.revision, item.body]), [["a", 1, "one"]]);
  assert.equal(store.getItem("thr_a", "b"), null);
});

test("unseen counts follow each item, and seen marks never move backward or past the latest revision", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.applyItemChanges("thr_a", [
    { op: "set", key: "a", section: "needs-you", title: "A" },
    { op: "set", key: "b", section: "worth-knowing", title: "B" },
    { op: "set", key: "c", section: "worth-knowing", title: "C" },
  ], 10);
  assert.deepEqual(store.itemCounts("thr_a"), { open: 3, new: 3, updated: 0, closed: 0, archived: 0 });
  store.markItemsSeen("thr_a", [{ key: "a", revision: 1 }, { key: "b", revision: 1 }, { key: "c", revision: 1 }]);
  store.applyItemChanges("thr_a", [
    { op: "set", key: "a", body: "more", note: "More detail" },
    { op: "close", key: "b", note: "Done" },
  ], 11);
  assert.deepEqual(store.itemCounts("thr_a"), { open: 2, new: 0, updated: 1, closed: 1, archived: 1 });
  assert.deepEqual(store.closedItems("thr_a", { unseenOnly: true, limit: 10 }).map((item) => item.key), ["b"]);
  store.markItemsSeen("thr_a", [{ key: "a", revision: 99 }, { key: "b", revision: 2 }]);
  store.markItemsSeen("thr_a", [{ key: "a", revision: 1 }]);
  assert.equal(store.getItem("thr_a", "a")?.seenRevision, 2);
  assert.deepEqual(store.itemCounts("thr_a"), { open: 2, new: 0, updated: 0, closed: 0, archived: 1 });
  assert.deepEqual(store.closedItems("thr_a", { unseenOnly: true, limit: 10 }), []);
});

test("old revisions are pruned past the retention limit, and removal forgets every item", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.applyItemChanges("thr_a", [{ op: "set", key: "a", section: "needs-you", title: "A", body: "v1" }], 1);
  for (let index = 2; index <= REVISION_RETENTION + 3; index += 1) {
    store.applyItemChanges("thr_a", [{ op: "set", key: "a", body: `v${index}`, note: `step ${index}` }], index);
  }
  const history = store.itemHistory("thr_a", "a");
  assert.equal(history.length, REVISION_RETENTION);
  assert.equal(history.at(-1)?.revision, 4);
  assert.equal(history[0].body, `v${REVISION_RETENTION + 3}`);
  store.removeListener("thr_a");
  assert.equal(store.getItem("thr_a", "a"), null);
  assert.deepEqual(store.itemHistory("thr_a", "a"), []);
});

test("upgrading turns the latest brief into items, kept seen only if the user had seen that version", () => {
  const db = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS.slice(0, 3)) db.exec(migration);
  const brief = db.prepare("INSERT INTO brief_versions (thread_id, version, markdown, created_at) VALUES (?, ?, ?, ?)");
  brief.run("thr_a", 1, "## Needs you\n- **Old** item", 1);
  brief.run("thr_a", 2, "## Needs you\n- **Reply to John** (PR). Due Nov 23.\n\n## Worth knowing\n- Watching production.", 2);
  brief.run("thr_b", 1, "- **Other**", 1);
  db.prepare("INSERT INTO brief_seen (thread_id, version) VALUES (?, ?)").run("thr_a", 2);
  for (const migration of MIGRATIONS.slice(3)) db.exec(migration);
  const store = createStore(db as unknown as SqlDb);
  const legacy = store.legacyBriefs().sort((a, b) => a.threadId.localeCompare(b.threadId));
  assert.deepEqual(legacy.map((entry) => [entry.threadId, entry.seen]), [["thr_a", true], ["thr_b", false]]);
  for (const entry of legacy) store.convertLegacyBrief(entry.threadId, splitBrief(entry.markdown), entry.seen, 5);
  assert.deepEqual(store.legacyBriefs(), []);
  assert.deepEqual(store.openItems("thr_a").map((item) => [item.section, item.title, item.body]).sort(), [
    ["needs-you", "Reply to John", "(PR). Due Nov 23."],
    ["worth-knowing", "Watching production", ""],
  ]);
  assert.deepEqual(store.itemCounts("thr_a"), { open: 2, new: 0, updated: 0, closed: 0, archived: 0 });
  assert.deepEqual(store.itemCounts("thr_b"), { open: 1, new: 1, updated: 0, closed: 0, archived: 0 });
});

test("splitting a brief gives each top-level bullet its own item, keeping sub-bullets and unique keys", () => {
  const items = splitBrief([
    "## Needs you",
    "",
    "- **Bakery site: build decisions** (chat, overnight). The file room stays.",
    "  - **AI** classifies files.",
    "  - **Sponsors** approve.",
    "- **Apply to the grant?** Sam asks.",
    "## Worth knowing",
    "- **Apply to the grant?** A second one.",
    "- Commits are not pushed yet. Push them soon.",
    "- A bullet with no sentence end that just goes on",
    `- ${"word ".repeat(40)}and the end`,
  ].join("\n"));
  assert.deepEqual(items, [
    {
      key: "bakery-site-build-decisions",
      section: "needs-you",
      title: "Bakery site: build decisions",
      body: "(chat, overnight). The file room stays.\n- **AI** classifies files.\n- **Sponsors** approve.",
    },
    { key: "apply-to-the-grant", section: "needs-you", title: "Apply to the grant?", body: "Sam asks." },
    { key: "apply-to-the-grant-2", section: "worth-knowing", title: "Apply to the grant?", body: "A second one." },
    { key: "commits-are-not-pushed-yet", section: "worth-knowing", title: "Commits are not pushed yet", body: "Push them soon." },
    {
      key: "a-bullet-with-no-sentence-end-that-just-goes-on",
      section: "worth-knowing",
      title: "A bullet with no sentence end that just goes on",
      body: "",
    },
    {
      key: "word-word-word-word-word-word-word-word-word",
      section: "worth-knowing",
      title: `${"word ".repeat(24).trim()}…`,
      body: `${"word ".repeat(40)}and the end`,
    },
  ]);
});

test("a word diff marks only the words that changed, keeping a replaced phrase together", () => {
  assert.deepEqual(diffWords("Sponsors may approve before publication.", "Sponsors approve before publication. No takedown clocks."), [
    { kind: "same", text: "Sponsors " },
    { kind: "removed", text: "may " },
    { kind: "same", text: "approve before publication." },
    { kind: "added", text: " No takedown clocks." },
  ]);
  assert.deepEqual(diffWords("Email John on Friday.", "Email Ricardo Oliveira by Monday."), [
    { kind: "same", text: "Email " },
    { kind: "removed", text: "John on Friday." },
    { kind: "added", text: "Ricardo Oliveira by Monday." },
  ]);
  assert.deepEqual(diffWords("", "new"), [{ kind: "added", text: "new" }]);
  assert.equal(plainText("**Bold** [link](https://x.y) `code`\n- item"), "Bold link code\n• item");
});

test("a failed send returns its events to the queue", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.ingest("thr_a", "e1", [item(1, "one")], 5);
  const wake = store.createWake("thr_a", store.pendingEvents("thr_a").map((event) => event.id), false, 10);
  store.discardWake(wake.id);
  assert.deepEqual(store.pendingEvents("thr_a").map((event) => event.text), ["one"]);
  assert.equal(store.openWake("thr_a"), null);
});

test("paused listeners do not deliver, and removal forgets their events", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.ingest("thr_a", "e1", [item(1, "one")], 5);
  store.setEnabled("thr_a", false, 6);
  assert.deepEqual(store.threadsWithPendingEvents(), []);
  store.setEnabled("thr_a", true, 7);
  assert.deepEqual(store.threadsWithPendingEvents(), ["thr_a"]);
  store.removeListener("thr_a");
  assert.deepEqual(store.recentEvents("thr_a", 10), []);
});

test("bursts wait for quiet, but never longer than the maximum wait", () => {
  const event = (receivedAt: number) => ({ text: "x", occurredAt: receivedAt, receivedAt });
  assert.equal(isDue([], 10_000, 0), false);
  assert.equal(isDue([event(0), event(5_000)], 10_000, 14_000), false);
  assert.equal(isDue([event(0), event(5_000)], 10_000, 15_000), true);
  const steady = Array.from({ length: 30 }, (_, index) => event(index * 2_000));
  assert.equal(isDue(steady, 10_000, 58_000), false);
  assert.equal(isDue(steady, 10_000, maxWaitMs(10_000)), true);
});

test("read state: an unread thread stays known as unread", () => {
  assert.equal(isUnread({ lastReadAt: null, latestAttentionAt: null }), false);
  assert.equal(isUnread({ lastReadAt: null, latestAttentionAt: 5 }), true);
  assert.equal(isUnread({ lastReadAt: 4, latestAttentionAt: 5 }), true);
  assert.equal(isUnread({ lastReadAt: 5, latestAttentionAt: 5 }), false);
});


test("a wake is hidden from the user and carries the events and the current items", () => {
  const events = Array.from({ length: 45 }, (_, index) => ({ text: `event ${index}`, occurredAt: 0, receivedAt: 0 }));
  const parts = formatWake({
    threadId: "thr_a",
    description: 'Watch "chat"',
    machineName: "Windows",
    updates: "list",
    steered: false,
    firstWake: false,
    events,
    items: [{ key: "reply-sam", section: "needs-you", title: "Reply to Sam", body: "He asked twice.\n- by Friday" }],
    recentlyClosed: [{ key: "vendor", section: "worth-knowing", title: "Vendor call", body: "" }],
    timeZone: "UTC",
  });
  assert.equal(parts.length, 1);
  const [wake] = parts;
  assert.equal(wake.visibility, "agent-only");
  assert.match(wake.text, /45 new events/);
  assert.match(wake.text, /event 39/);
  assert.doesNotMatch(wake.text, /event 40\b/);
  assert.match(wake.text, /and 5 more/);
  assert.match(wake.text, /Watch 'chat'/);
  assert.match(wake.text, /action "items"/);
  assert.match(wake.text, /- reply-sam \[needs-you\] Reply to Sam\n {2}He asked twice\.\n {2}- by Friday/);
  assert.match(wake.text, /Recently closed[^\n]*\n- vendor: Vendor call/);
});

test("settings default to chat and steering, and survive replacing the script", () => {
  const store = openStore();
  const created = store.upsertListener(input, 1);
  assert.equal(created.updates, "chat");
  assert.equal(created.steer, true);
  assert.equal(store.configure("thr_a", { updates: "list", steer: false }, 2), true);
  store.configure("thr_a", { debounceMs: 1_000 }, 3);
  const configured = store.getListener("thr_a");
  assert.deepEqual([configured?.updates, configured?.steer, configured?.debounceMs, configured?.revision], ["list", false, 1_000, 1]);
  const replaced = store.upsertListener(input, 4);
  assert.deepEqual([replaced.updates, replaced.steer], ["list", false]);
  assert.equal(store.configure("thr_missing", { steer: true }, 5), false);
});

test("events join a running turn only when steering is on", () => {
  const status = (threadStatus: string, steer: boolean, hasOpenWake = false) => deliveryMode({ threadStatus, steer, hasOpenWake });
  assert.equal(status("active", true), "steer");
  assert.equal(status("active", true, true), "steer");
  assert.equal(status("active", false), "wait");
  assert.equal(status("starting", true), "wait");
  assert.equal(status("stopping", true), "wait");
  assert.equal(status("idle", true), "start");
  assert.equal(status("idle", true, true), "wait");
});

test("events steered into the user's own turn do not make it a quiet wake-up", () => {
  const store = openStore();
  store.upsertListener(input, 1);
  store.createWake("thr_a", [], false, 10, { steered: true });
  assert.equal(store.settleWake("thr_a", 11, { requireStarted: true })?.joinedOnly, true);

  store.createWake("thr_a", [], true, 20);
  store.markWakeStarted("thr_a", 21);
  store.createWake("thr_a", [], false, 22, { steered: true });
  const settled = store.settleWake("thr_a", 23, { requireStarted: true });
  assert.equal(settled?.joinedOnly, false);
  assert.equal(settled?.wasUnread, true);
  assert.equal(store.openWake("thr_a"), null);
});

test("a chat wake carries only the events and how to stay silent, and a steered one protects the running turn", () => {
  const wake = (steered: boolean, firstWake = false) => formatWake({
    threadId: "thr_a",
    description: "Chat",
    machineName: "Windows",
    updates: "chat",
    steered,
    firstWake,
    events: [{ text: "never mind", occurredAt: 0, receivedAt: 0 }],
    items: [],
    recentlyClosed: [],
    timeZone: "UTC",
  })[0]?.text ?? "";
  assert.equal(
    wake(false),
    "Always on: 1 new event. Reply ::silent if there is nothing to tell the user.\n\n[12:00 AM] never mind",
  );
  assert.match(wake(false, true), /whole reply[\s\S]*never mind$/);
  assert.match(wake(true), /while you work\. Finish any reply you owe the user/);
});

test("the next delivery time follows the quiet period and its cap", () => {
  const event = (receivedAt: number) => ({ text: "x", occurredAt: receivedAt, receivedAt });
  assert.equal(dueAt([], 1_000), null);
  assert.equal(dueAt([event(0), event(500)], 1_000), 1_500);
  assert.equal(dueAt([event(0), event(59_900)], 1_000), 60_000);
});
