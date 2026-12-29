import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  ITEM_KEY_PATTERN,
  PLUGIN_ID,
  REALTIME_CHANNEL,
  SKILL_NAME,
  TOOL_NAME,
  hostContract,
  hostSignals,
  itemSectionSchema,
  rpcContract,
  updatesModeSchema,
  type ItemView,
  type RevisionView,
  type ScriptSource,
  type StatusView,
  type UpdatesMode,
  type ViewState,
} from "./lib/contract";
import {
  CHAT_GUIDANCE,
  DEFAULT_DEBOUNCE_MS,
  ITEM_GUIDANCE,
  STALE_WAKE_MS,
  deliveryMode,
  dueAt,
  formatItems,
  formatWake,
  isDue,
  isUnread,
} from "./lib/delivery";
import { splitBrief } from "./lib/legacy";
import { ItemChangeError, MIGRATIONS, createStore, desiredOf, type ItemChange, type Listener, type ListenerSettings } from "./lib/store";

const TICK_MS = 5_000;
const HOST_SYNC_TIMEOUT_MS = 20_000;
const MAX_SCRIPT_BYTES = 1_000_000;
const RESTORE_UNREAD_DELAY_MS = 4_000;
const MAX_TITLE_CHARS = 160;
const MAX_BODY_CHARS = 3_000;
const MAX_NOTE_CHARS = 300;
const RECENTLY_CLOSED_IN_WAKE = 10;

const UPDATES_LABELS = { chat: "written in the thread", list: "kept in a list" } as const;
const SECTION_LABELS = { "needs-you": "Needs you", "worth-knowing": "Worth knowing" } as const;

const itemChangeSchema = z.object({
  op: z.enum(["set", "close"]).describe('"set" adds, updates or reopens the item with this key; "close" archives it'),
  key: z.string().regex(ITEM_KEY_PATTERN).describe("Stable id for the topic: lowercase letters, digits and dashes, e.g. stellar-fund-application"),
  section: itemSectionSchema.optional().describe("Needed for a new item"),
  title: z.string().min(1).max(MAX_TITLE_CHARS).optional().describe("Needed for a new item"),
  body: z.string().max(MAX_BODY_CHARS).optional().describe("Markdown: a few sentences or bullets"),
  note: z.string().min(1).max(MAX_NOTE_CHARS).optional()
    .describe("One line saying what changed; required when updating, reopening or closing"),
}).strict();

interface Machine {
  id: string;
  name: string;
  connected: boolean;
}

const toolSchema = z.object({
  action: z.enum(["status", "set", "configure", "pause", "resume", "remove", "items", "events"]),
  threadId: z.string().min(1).optional(),
  description: z.string().min(1).max(300).optional(),
  scriptPath: z.string().min(1).optional(),
  machine: z.string().min(1).optional(),
  runInPlace: z.boolean().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().min(1).optional(),
  interpreter: z.array(z.string().min(1)).min(1).optional(),
  debounceSeconds: z.number().min(0).max(3600).optional(),
  updates: updatesModeSchema.optional().describe('"chat" (default): you write updates in the thread; "list": you keep an items list in the side panel'),
  steer: z.boolean().optional().describe("true (default): events reach you mid-turn; false: they wait until the turn ends"),
  changes: z.array(itemChangeSchema).min(1).max(50).optional(),
  attention: z.boolean().optional(),
}).strict();

const TOOL_DESCRIPTION = [
  "Keep a thread listening for events. A listener is a script bb keeps running on a machine; every line it prints to stdout wakes the thread with that text.",
  'action "set" attaches or replaces the listener (needs description and scriptPath, an absolute path on this thread\'s machine; the script is copied unless runInPlace). Follow the always-on skill before writing one.',
  '"configure" changes only updates, steer or debounceSeconds, without restarting the script.',
  '"status" shows it, "events" shows recent events and the script\'s stderr, "pause"/"resume"/"remove" control it.',
  '"items" (only when updates is "list") lists the thread\'s items, the separate topics the user follows in the Always on panel; with changes it adds, updates, reopens or closes them, each change kept in that item\'s history. attention: true during a wake-up notifies the user and leaves the thread unread because an item has something new for them.',
  "threadId defaults to this thread, or to the thread being set up when called from an Always on setup chat.",
].join(" ");

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fileName(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).pop() ?? "listener";
}

function isAbsolutePath(value: string): boolean {
  return /^(?:[a-zA-Z]:[\\/]|\/|\\\\)/.test(value);
}

function ago(at: number | null, now: number): string {
  if (at === null) return "never";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
}

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  const store = createStore(db);
  const host = bb.hosts.experimental_client({ contract: hostContract, experimental_signals: hostSignals });
  const machines = new Map<string, Machine>();
  const hostErrors = new Map<string, string>();
  const restoreTimers = new Set<NodeJS.Timeout>();
  let primaryHostId: string | null = null;
  let kickWaiter: (() => void) | null = null;
  let kicked = false;

  const kick = () => {
    kicked = true;
    kickWaiter?.();
  };
  const publish = (threadId: string) => {
    try {
      bb.realtime.publish(REALTIME_CHANNEL, { threadId });
    } catch (error) {
      bb.log.warn(`realtime publish failed: ${errorText(error)}`);
    }
  };

  const refreshMachines = async () => {
    const hosts = await bb.sdk.hosts.list();
    machines.clear();
    for (const item of hosts) machines.set(item.id, { id: item.id, name: item.name, connected: item.status === "connected" });
    primaryHostId ??= (await bb.sdk.system.config()).primaryHostId;
  };
  const machineFor = async (hostId: string): Promise<Machine | null> => {
    if (!machines.has(hostId)) await refreshMachines().catch(() => undefined);
    return machines.get(hostId) ?? null;
  };
  const resolveMachine = async (selector: string | undefined): Promise<string> => {
    await refreshMachines();
    if (!selector) {
      if (!primaryHostId) throw new PluginCliError("bb has no primary machine to run the listener on.", { code: "machine_required" });
      return primaryHostId;
    }
    const lowered = selector.toLowerCase();
    const match = [...machines.values()].find((item) => item.id === selector || item.name.toLowerCase() === lowered);
    if (!match) {
      throw new PluginCliError(`Unknown machine: ${selector}`, {
        code: "machine_not_found",
        hint: `Known machines: ${[...machines.values()].map((item) => item.name).join(", ")}`,
      });
    }
    return match.id;
  };
  const threadHostId = async (threadId: string): Promise<string> => {
    const thread = await bb.sdk.threads.get({ threadId });
    if (!thread.environmentId) throw new PluginCliError("This thread has no environment, so its machine is unknown.", { code: "machine_required" });
    return (await bb.sdk.environments.get({ environmentId: thread.environmentId })).hostId;
  };

  const viewState = (listener: Listener | null, machine: Machine | null): ViewState => {
    if (!listener) return "off";
    if (!listener.enabled) return "paused";
    if (!machine?.connected || hostErrors.has(listener.hostId)) return "waiting";
    return listener.status?.state ?? "starting";
  };

  const liveSetupThread = async (threadId: string): Promise<string | null> => {
    for (const setupThreadId of store.setupThreadsFor(threadId)) {
      try {
        const thread = await bb.sdk.threads.get({ threadId: setupThreadId });
        if (thread.archivedAt === null && thread.deletedAt === null) return setupThreadId;
      } catch {
        store.removeSetupThread(setupThreadId);
        continue;
      }
      store.removeSetupThread(setupThreadId);
    }
    return null;
  };

  const itemCounts = (threadId: string): StatusView["items"] => {
    const { open, new: added, updated, closed } = store.itemCounts(threadId);
    return { open, new: added, updated, closed };
  };

  const statusView = async (threadId: string, options: { includeScript: boolean }): Promise<StatusView> => {
    const listener = store.getListener(threadId);
    const machine = listener ? await machineFor(listener.hostId) : null;
    const lastWake = store.lastWake(threadId);
    const status = listener?.status ?? null;
    const hostError = listener ? hostErrors.get(listener.hostId) ?? null : null;
    return {
      threadId,
      state: viewState(listener, machine),
      description: listener?.description ?? null,
      machine,
      script: listener
        ? {
            name: listener.source.kind === "copy" ? listener.source.name : fileName(listener.source.path),
            location: listener.source.kind === "copy" ? "Copied into bb" : listener.source.path,
            content: options.includeScript && listener.source.kind === "copy" ? listener.source.content : null,
          }
        : null,
      startedAt: status?.startedAt ?? null,
      restarts: status?.restarts ?? 0,
      error: status?.error ?? hostError,
      stderrTail: status?.stderrTail ?? [],
      lastEventAt: store.lastEventAt(threadId),
      lastWake: lastWake ? { at: lastWake.sentAt, attention: lastWake.attention, eventCount: lastWake.eventCount } : null,
      updates: listener?.updates ?? "chat",
      steer: listener?.steer ?? true,
      debounceMs: listener?.debounceMs ?? DEFAULT_DEBOUNCE_MS,
      items: itemCounts(threadId),
      pendingEvents: store.pendingEvents(threadId).length,
      recentEvents: store.recentEvents(threadId, 10).map((event) => ({
        at: event.occurredAt,
        text: event.text.slice(0, 2000),
        delivered: event.wakeId !== null,
      })),
      setupThreadId: await liveSetupThread(threadId),
    };
  };

  const describe = (view: StatusView): string => {
    const now = Date.now();
    if (view.state === "off") return `Always on is off for ${view.threadId}.`;
    const lines = [
      `Always on for ${view.threadId}: ${view.state}`,
      `Listens for: ${view.description}`,
      `Machine: ${view.machine?.name ?? "unknown"}${view.machine && !view.machine.connected ? " (disconnected)" : ""}`,
      `Script: ${view.script?.name} (${view.script?.location})`,
      `Last event: ${ago(view.lastEventAt, now)} · Last wake-up: ${view.lastWake ? `${ago(view.lastWake.at, now)}${view.lastWake.attention ? " (needed you)" : ""}` : "never"} · Waiting to deliver: ${view.pendingEvents}`,
    ];
    lines.push(
      `Updates: ${UPDATES_LABELS[view.updates]} · New events while working: ${view.steer ? "steer in" : "wait"} · Batched for ${view.debounceMs / 1000}s`,
    );
    if (view.restarts > 0) lines.push(`Restarts: ${view.restarts}`);
    if (view.error) lines.push(`Error: ${view.error}`);
    return lines.join("\n");
  };

  const assertCanManage = (callerThreadId: string | undefined, targetThreadId: string) => {
    if (!callerThreadId || callerThreadId === targetThreadId) return;
    if (store.setupTarget(callerThreadId) === targetThreadId) return;
    throw new PluginCliError("A thread can only manage its own listener, or the one it is setting up.", { code: "forbidden" });
  };

  const setListener = async (args: {
    threadId: string;
    description: string;
    scriptPath: string;
    scriptHostId: string;
    machine: string | undefined;
    runInPlace: boolean;
    args: string[];
    cwd: string | null;
    interpreter: string[] | null;
    debounceMs: number;
    settings: ListenerSettings;
  }) => {
    const target = await bb.sdk.threads.get({ threadId: args.threadId });
    if (target.archivedAt !== null || target.deletedAt !== null) {
      throw new PluginCliError("That thread is archived or deleted.", { code: "thread_unavailable" });
    }
    if (!isAbsolutePath(args.scriptPath)) throw new PluginCliError("scriptPath must be an absolute path.", { code: "invalid_arguments" });
    if (args.cwd !== null && !isAbsolutePath(args.cwd)) throw new PluginCliError("cwd must be an absolute path.", { code: "invalid_arguments" });
    const hostId = await resolveMachine(args.machine);
    let source: ScriptSource;
    if (args.runInPlace) {
      if (hostId !== args.scriptHostId) {
        throw new PluginCliError("runInPlace needs the listener to run on the machine that has the script.", {
          code: "invalid_arguments",
          hint: "Drop runInPlace to copy the script, or set machine to the script's machine.",
        });
      }
      source = { kind: "path", path: args.scriptPath };
    } else {
      const file = await bb.sdk.files.read({ hostId: args.scriptHostId, path: args.scriptPath });
      if (file.contentEncoding !== "utf8") throw new PluginCliError("The script must be a UTF-8 text file.", { code: "invalid_arguments" });
      if (file.content.length > MAX_SCRIPT_BYTES) throw new PluginCliError("The script is larger than 1 MB.", { code: "invalid_arguments" });
      source = { kind: "copy", name: fileName(args.scriptPath), content: file.content };
    }
    store.upsertListener({
      threadId: args.threadId,
      description: args.description.trim(),
      hostId,
      source,
      interpreter: args.interpreter,
      args: args.args,
      cwd: args.cwd,
      debounceMs: args.debounceMs,
    }, Date.now());
    store.configure(args.threadId, args.settings, Date.now());
    publish(args.threadId);
    kick();
    return statusView(args.threadId, { includeScript: false });
  };

  const configure = async (threadId: string, settings: ListenerSettings) => {
    if (!store.configure(threadId, settings, Date.now())) {
      throw new PluginCliError("This thread has no Always on listener.", { code: "not_found" });
    }
    publish(threadId);
    kick();
    return statusView(threadId, { includeScript: false });
  };

  const setEnabled = async (threadId: string, enabled: boolean) => {
    if (!store.setEnabled(threadId, enabled, Date.now())) {
      throw new PluginCliError("This thread has no Always on listener.", { code: "not_found" });
    }
    publish(threadId);
    kick();
    return statusView(threadId, { includeScript: false });
  };

  const removeListener = async (threadId: string) => {
    store.removeListener(threadId);
    publish(threadId);
    kick();
    return statusView(threadId, { includeScript: false });
  };

  const applyItems = (threadId: string, changes: readonly ItemChange[], attention: boolean): string => {
    const listener = store.getListener(threadId);
    if (!listener) throw new PluginCliError("This thread has no Always on listener.", { code: "not_found" });
    if (listener.updates === "chat") {
      throw new PluginCliError("This thread's updates are written in the thread, so it keeps no items.", {
        code: "invalid_arguments",
        hint: "Tell the user in your reply instead.",
      });
    }
    for (const change of changes) {
      if (change.op === "close" && (change.section !== undefined || change.title !== undefined || change.body !== undefined)) {
        throw new PluginCliError(`Closing "${change.key}" takes only key and note.`, { code: "invalid_arguments" });
      }
    }
    let results: ReturnType<typeof store.applyItemChanges>;
    try {
      results = store.applyItemChanges(threadId, changes, Date.now());
    } catch (error) {
      if (error instanceof ItemChangeError) {
        throw new PluginCliError(`${error.message} Nothing was saved.`, { code: "invalid_arguments" });
      }
      throw error;
    }
    const changed = results.some((result) => result.outcome !== "unchanged");
    const flagged = changed && attention && store.markAttention(threadId);
    if (changed) publish(threadId);
    const lines = results.map((result) =>
      `${result.key}: ${result.outcome}${result.outcome === "unchanged" ? "" : ` (revision ${result.revision})`}`);
    if (flagged) lines.push("The user will be notified when this wake-up ends.");
    return lines.join("\n");
  };

  const itemsText = (threadId: string): string => {
    const open = store.openItems(threadId);
    const archived = store.itemCounts(threadId).archived;
    return `${formatItems(open, store.closedItems(threadId, { unseenOnly: false, limit: RECENTLY_CLOSED_IN_WAKE }))}\n\nArchived: ${archived}`;
  };

  const seenLabel = (item: ItemView): string => {
    if (item.seenRevision >= item.revision) return "";
    if (item.closedAt !== null) return " [closed, unseen]";
    return item.seenRevision === 0 ? " [new]" : " [updated]";
  };

  const itemLine = (item: ItemView, now: number): string => {
    const body = item.body ? `\n${item.body.split(/\r?\n/).map((line) => `    ${line}`).join("\n")}` : "";
    const note = item.note ? ` · ${item.note}` : "";
    return `  ${item.title}${seenLabel(item)}\n    ${item.key} · revision ${item.revision} · ${ago(item.updatedAt, now)}${note}${body}`;
  };

  const itemListText = (threadId: string, archived: boolean): string => {
    const now = Date.now();
    if (archived) {
      const closed = store.closedItems(threadId, { unseenOnly: false, limit: 500 });
      return closed.length ? `Archive:\n${closed.map((item) => itemLine(item, now)).join("\n")}` : "The archive is empty.";
    }
    const open = store.openItems(threadId);
    const closedUnseen = store.closedItems(threadId, { unseenOnly: true, limit: 500 });
    const blocks = (["needs-you", "worth-knowing"] as const).map((section) => {
      const items = open.filter((item) => item.section === section);
      return items.length ? `${SECTION_LABELS[section]}:\n${items.map((item) => itemLine(item, now)).join("\n")}` : null;
    });
    if (closedUnseen.length) blocks.push(`Closed since last seen:\n${closedUnseen.map((item) => itemLine(item, now)).join("\n")}`);
    const text = blocks.filter(Boolean).join("\n\n");
    return text || "No open items.";
  };

  const historyText = (item: ItemView, history: readonly RevisionView[]): string => {
    const lines = [`${item.title} (${item.key}, ${SECTION_LABELS[item.section]}${item.closedAt === null ? "" : ", closed"})`, ""];
    for (const revision of history) {
      lines.push(`${revision.revision}. ${new Date(revision.at).toLocaleString()} · ${revision.kind}${revision.note ? ` · ${revision.note}` : ""}`);
      if (revision.body) lines.push(...revision.body.split(/\r?\n/).map((line) => `     ${line}`));
    }
    return lines.join("\n");
  };

  const markAllSeen = (threadId: string) => {
    const items = [...store.openItems(threadId), ...store.closedItems(threadId, { unseenOnly: true, limit: 500 })];
    store.markItemsSeen(threadId, items.map((item) => ({ key: item.key, revision: item.revision })));
  };

  const convertLegacyBriefs = () => {
    for (const legacy of store.legacyBriefs()) {
      try {
        store.convertLegacyBrief(legacy.threadId, splitBrief(legacy.markdown), legacy.seen, Date.now());
        publish(legacy.threadId);
      } catch (error) {
        bb.log.warn(`could not convert the brief of ${legacy.threadId} into items: ${errorText(error)}`);
      }
    }
  };
  convertLegacyBriefs();

  const eventsText = (threadId: string, limit: number): string => {
    const listener = store.getListener(threadId);
    if (!listener) return `Always on is off for ${threadId}.`;
    const events = store.recentEvents(threadId, limit);
    const lines = events.length
      ? events.reverse().map((event) => `${new Date(event.occurredAt).toISOString()} ${event.wakeId === null ? "[waiting]" : "[delivered]"} ${event.text}`)
      : ["No events yet."];
    const stderr = listener.status?.stderrTail ?? [];
    return [
      `Recent events for ${threadId}:`,
      ...lines,
      "",
      stderr.length ? "Listener stderr (latest lines):" : "Listener stderr: empty",
      ...stderr,
    ].join("\n");
  };

  const setupSeed = async (threadId: string, title: string | null): Promise<string> => {
    await refreshMachines().catch(() => undefined);
    const listener = store.getListener(threadId);
    const machineLines = [...machines.values()].map((machine) =>
      `- ${machine.name}${machine.id === primaryHostId ? " (runs bb's server, always on, the default)" : ""}${machine.connected ? "" : " (disconnected now)"}`);
    const current = listener
      ? `Current listener: "${listener.description}" on ${(await machineFor(listener.hostId))?.name ?? listener.hostId}, script ${listener.source.kind === "copy" ? listener.source.name : listener.source.path}. The user may want to change it.`
      : "This thread has no listener yet.";
    return [
      `You are now the Always on setup assistant for thread ${threadId}${title ? ` ("${title.replaceAll('"', "'")}")` : ""}. The conversation above is that thread's history, copied so you understand its context. Do not continue that conversation's work.`,
      "The user will describe, by typing or by voice, what the thread should keep an eye on. Build a listener script for it, test it, and attach it with the always_on tool (action \"set\"; threadId defaults to that thread). Read the always-on skill first and follow it.",
      "Ask only what you truly need. When the listener is attached, confirm in one or two plain sentences what will wake the thread and where it runs.",
      current,
      "Machines:",
      ...machineLines,
      "Listeners on a machine that sleeps or disconnects pause until it reconnects, then restart by themselves and catch up from their saved state.",
    ].join("\n");
  };

  const openSetup = async (threadId: string): Promise<string> => {
    const existing = await liveSetupThread(threadId);
    if (existing) return existing;
    const target = await bb.sdk.threads.get({ threadId });
    const fork = await bb.sdk.threads.fork({
      sourceThreadId: threadId,
      lifecycleOwnerThreadId: threadId,
      visibility: "hidden",
      title: "Always on setup",
      agentContextSeed: [{ type: "text", text: await setupSeed(threadId, target.title), mentions: [], visibility: "agent-only" }],
    });
    store.addSetupThread(fork.id, threadId, Date.now());
    publish(threadId);
    return fork.id;
  };

  const syncHost = async (hostId: string, listeners: readonly Listener[]): Promise<Set<string>> => {
    const changed = new Set<string>();
    const acks = Object.fromEntries(listeners
      .filter((listener) => listener.ackEpoch !== null)
      .map((listener) => [listener.threadId, { epoch: listener.ackEpoch as string, seq: listener.ackSeq }]));
    const result = await host.call("sync", { listeners: listeners.map(desiredOf), acks }, { hostId, timeoutMs: HOST_SYNC_TIMEOUT_MS });
    const now = Date.now();
    for (const listener of listeners) {
      const status = result.listeners[listener.threadId] ?? null;
      const before = JSON.stringify({ ...listener.status, stderrTail: undefined, startedAt: undefined });
      const after = JSON.stringify({ ...status, stderrTail: undefined, startedAt: undefined });
      if (before !== after) changed.add(listener.threadId);
      store.saveStatus(listener.threadId, status, now);
      const outbox = result.outboxes[listener.threadId];
      if (outbox && outbox.items.length > 0) {
        if (store.ingest(listener.threadId, outbox.epoch, outbox.items, now) > 0) changed.add(listener.threadId);
      }
    }
    if (listeners.length === 0) store.forgetHost(hostId);
    return changed;
  };

  const waitUntilDue = (): number => {
    const now = Date.now();
    let wait = TICK_MS;
    for (const threadId of store.threadsWithPendingEvents()) {
      const at = dueAt(store.pendingEvents(threadId), store.getListener(threadId)?.debounceMs ?? DEFAULT_DEBOUNCE_MS);
      if (at !== null && at > now) wait = Math.min(wait, at - now);
    }
    return wait;
  };

  const deliverDue = async (): Promise<Set<string>> => {
    const changed = new Set<string>();
    for (const threadId of store.threadsWithPendingEvents()) {
      const now = Date.now();
      const listener = store.getListener(threadId);
      if (!listener?.enabled) continue;
      const pending = store.pendingEvents(threadId);
      if (!isDue(pending, listener.debounceMs, now)) continue;
      let open = store.openWake(threadId);
      if (open && now - open.sentAt >= STALE_WAKE_MS) {
        store.settleWake(threadId, now, { requireStarted: false });
        open = null;
      }
      let thread: Awaited<ReturnType<typeof bb.sdk.threads.get>>;
      try {
        thread = await bb.sdk.threads.get({ threadId });
      } catch (error) {
        bb.log.warn(`could not read ${threadId} for delivery: ${errorText(error)}`);
        continue;
      }
      if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
      const mode = deliveryMode({ threadStatus: thread.status, steer: listener.steer, hasOpenWake: open !== null });
      if (mode === "wait") continue;
      const steered = mode === "steer";
      const machine = await machineFor(listener.hostId);
      const firstWake = store.lastWake(threadId) === null;
      const wake = store.createWake(threadId, pending.map((event) => event.id), isUnread(thread), now, { steered });
      try {
        await bb.sdk.threads.send({
          threadId,
          mode: steered ? "auto" : "queue-if-active",
          background: listener.updates === "list",
          input: formatWake({
            threadId,
            description: listener.description,
            machineName: machine?.name ?? "a machine",
            updates: listener.updates,
            steered,
            firstWake,
            events: pending,
            items: store.openItems(threadId),
            recentlyClosed: store.closedItems(threadId, { unseenOnly: false, limit: RECENTLY_CLOSED_IN_WAKE }),
          }),
        });
        changed.add(threadId);
      } catch (error) {
        store.discardWake(wake.id);
        bb.log.warn(`could not wake ${threadId}: ${errorText(error)}`);
      }
    }
    return changed;
  };

  const tick = async () => {
    const changed = new Set<string>();
    try {
      await refreshMachines();
    } catch (error) {
      bb.log.warn(`could not list machines: ${errorText(error)}`);
    }
    const listeners = store.listListeners();
    const byHost = new Map<string, Listener[]>();
    for (const listener of listeners) {
      if (!listener.enabled) continue;
      byHost.set(listener.hostId, [...(byHost.get(listener.hostId) ?? []), listener]);
    }
    const hostIds = new Set([...byHost.keys(), ...store.seenHosts()]);
    for (const hostId of hostIds) {
      const mine = byHost.get(hostId) ?? [];
      if (!machines.get(hostId)?.connected) {
        for (const listener of mine) changed.add(listener.threadId);
        continue;
      }
      try {
        for (const threadId of await syncHost(hostId, mine)) changed.add(threadId);
        if (hostErrors.delete(hostId)) for (const listener of mine) changed.add(listener.threadId);
      } catch (error) {
        const message = errorText(error);
        if (hostErrors.get(hostId) !== message) {
          bb.log.warn(`sync with ${machines.get(hostId)?.name ?? hostId} failed: ${message}`);
          for (const listener of mine) changed.add(listener.threadId);
        }
        hostErrors.set(hostId, message);
      }
    }
    for (const threadId of await deliverDue()) changed.add(threadId);
    for (const threadId of changed) publish(threadId);
  };

  bb.background.service("always-on", {
    async start(signal) {
      signal.addEventListener("abort", () => kickWaiter?.(), { once: true });
      while (!signal.aborted) {
        kicked = false;
        try {
          await tick();
        } catch (error) {
          bb.log.error(`always-on tick failed: ${errorText(error)}`);
        }
        if (signal.aborted || kicked) continue;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitUntilDue());
          kickWaiter = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        kickWaiter = null;
      }
    },
  });

  host.experimental_onSignal("pending", () => kick());
  host.experimental_onWorkerExit(() => kick());

  bb.events.on("thread.active", ({ thread }) => {
    store.markWakeStarted(thread.id, Date.now());
  });
  bb.events.on("thread.idle", async ({ thread, lastAssistantText, silent }) => {
    const wake = store.settleWake(thread.id, Date.now(), { requireStarted: true });
    const told = store.getListener(thread.id)?.updates === "chat" && Boolean(lastAssistantText?.trim());
    if (wake && !silent && !wake.joinedOnly && !wake.attention && !told) {
      try {
        await bb.sdk.threads.markRead({ threadId: thread.id });
        if (wake.wasUnread) {
          const timer = setTimeout(() => {
            restoreTimers.delete(timer);
            void bb.sdk.threads.markUnread({ threadId: thread.id }).catch(() => undefined);
          }, RESTORE_UNREAD_DELAY_MS);
          restoreTimers.add(timer);
        }
      } catch (error) {
        bb.log.warn(`quiet wake-up on ${thread.id} could not keep the thread read: ${errorText(error)}`);
      }
    }
    if (wake) publish(thread.id);
    kick();
  });
  bb.events.on("thread.failed", ({ thread }) => {
    if (store.settleWake(thread.id, Date.now(), { requireStarted: false })) publish(thread.id);
    kick();
  });
  bb.events.on("thread.archived", ({ thread }) => {
    if (store.getListener(thread.id)?.enabled && store.setEnabled(thread.id, false, Date.now())) {
      publish(thread.id);
      kick();
    }
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    if (store.removeListener(thread.id)) kick();
    store.removeSetupThreadsFor(thread.id);
    store.removeSetupThread(thread.id);
  });
  bb.onDispose(() => {
    for (const timer of restoreTimers) clearTimeout(timer);
  });

  bb.agents.registerTool({
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    presentation: { label: { pending: "Updating Always on", completed: "Always on" } },
    parameters: toolSchema,
    async execute(input, ctx) {
      const threadId = input.threadId
        ?? (store.getListener(ctx.threadId) ? ctx.threadId : store.setupTarget(ctx.threadId) ?? ctx.threadId);
      try {
        if (input.action === "items") {
          if (!input.changes) return itemsText(threadId);
          assertCanManage(ctx.threadId, threadId);
          return `${applyItems(threadId, input.changes, input.attention === true && threadId === ctx.threadId)}\n\n${itemsText(threadId)}`;
        }
        if (input.action === "status") return describe(await statusView(threadId, { includeScript: false }));
        if (input.action === "events") return eventsText(threadId, 20);
        assertCanManage(ctx.threadId, threadId);
        const settings: ListenerSettings = { updates: input.updates, steer: input.steer };
        if (input.action === "configure") {
          return describe(await configure(threadId, {
            ...settings,
            debounceMs: input.debounceSeconds === undefined ? undefined : Math.round(input.debounceSeconds * 1000),
          }));
        }
        if (input.action === "pause") return describe(await setEnabled(threadId, false));
        if (input.action === "resume") return describe(await setEnabled(threadId, true));
        if (input.action === "remove") return describe(await removeListener(threadId));
        if (!input.description || !input.scriptPath) {
          return { content: [{ type: "text", text: 'action "set" needs description and scriptPath.' }], isError: true };
        }
        const view = await setListener({
          threadId,
          description: input.description,
          scriptPath: input.scriptPath,
          scriptHostId: await threadHostId(ctx.threadId),
          machine: input.machine,
          runInPlace: input.runInPlace ?? false,
          args: input.args ?? [],
          cwd: input.cwd ?? null,
          interpreter: input.interpreter ?? null,
          debounceMs: input.debounceSeconds === undefined ? DEFAULT_DEBOUNCE_MS : Math.round(input.debounceSeconds * 1000),
          settings,
        });
        return `${describe(view)}\nThe listener starts within a few seconds; check "events" for its stderr if it does not reach running.`;
      } catch (error) {
        return { content: [{ type: "text", text: errorText(error) }], isError: true };
      }
    },
  });

  bb.agents.configure(() => ({ tools: [TOOL_NAME], skills: [SKILL_NAME] }));

  bb.agents.contributeInstructions(({ threadId }) => {
    const target = store.setupTarget(threadId);
    if (target) return `This is an Always on setup chat for thread ${target}. Build and attach its listener with the ${TOOL_NAME} tool, following the ${SKILL_NAME} skill.`;
    const listener = store.getListener(threadId);
    if (!listener?.enabled) return null;
    if (listener.updates === "chat") {
      return [
        `This thread is Always on: a listener ("${listener.description.replaceAll('"', "'")}") wakes it with events.`,
        CHAT_GUIDANCE,
        "When the user talks to you, reply and work normally.",
      ].join(" ");
    }
    return [
      `This thread is Always on: a listener ("${listener.description.replaceAll('"', "'")}") wakes it with events the user does not see.`,
      `You keep its items with ${TOOL_NAME} (action "items"). ${ITEM_GUIDANCE}`,
      "When the user talks to you, reply and work normally, and also update the items whenever the conversation changes what they need to care about, for example closing one they say is handled.",
    ].join(" ");
  });

  bb.rpc.register(rpcContract, {
    status: ({ threadId }) => statusView(threadId, { includeScript: true }),
    listStates: async () => {
      if (machines.size === 0) await refreshMachines().catch(() => undefined);
      return store.listListeners().map((listener) => ({
        threadId: listener.threadId,
        state: viewState(listener, machines.get(listener.hostId) ?? null),
      }));
    },
    items: ({ threadId }) => ({
      open: store.openItems(threadId),
      closedUnseen: store.closedItems(threadId, { unseenOnly: true, limit: 500 }),
      archived: store.itemCounts(threadId).archived,
    }),
    archive: ({ threadId, limit }) => store.closedItems(threadId, { unseenOnly: false, limit }),
    itemHistory: ({ threadId, key }) => store.itemHistory(threadId, key),
    markSeen: ({ threadId, items }) => {
      store.markItemsSeen(threadId, items);
      publish(threadId);
      return itemCounts(threadId);
    },
    openSetup: async ({ threadId }) => ({ setupThreadId: await openSetup(threadId) }),
    configure: ({ threadId, updates, steer }) => configure(threadId, { updates, steer }),
    pause: ({ threadId }) => setEnabled(threadId, false),
    resume: ({ threadId }) => setEnabled(threadId, true),
    remove: ({ threadId }) => removeListener(threadId),
  });

  const threadArg = (positional: string | undefined, ctx: { threadId?: string }): string => {
    const threadId = positional ?? ctx.threadId;
    if (!threadId) throw new PluginCliError("Pass a thread id, or run this inside a thread.", { code: "missing_required" });
    return threadId;
  };
  const threadPositional = [{ name: "thread", description: "Thread id (defaults to the current thread)" }] as const;
  const jsonOption = { json: { type: "boolean", description: "Emit JSON" } } as const;
  const settingOptions = {
    updates: { type: "enum", values: ["chat", "list"], description: "Write updates in the thread (chat, the default) or keep an items list in the side panel" },
    "while-working": { type: "enum", values: ["steer", "wait"], description: "Events during a turn steer into it (the default) or wait until it ends" },
  } as const;
  const settingsFrom = (options: { updates?: string; "while-working"?: string }): ListenerSettings => ({
    updates: options.updates as UpdatesMode | undefined,
    steer: options["while-working"] === undefined ? undefined : options["while-working"] === "steer",
  });
  const viewResult = (view: StatusView, json: boolean | undefined) => ({
    exitCode: 0,
    stdout: json ? JSON.stringify(view, null, 2) : `${describe(view)}\n`,
  });

  bb.cli.register(defineCli({
    name: "always-on",
    summary: "Keep threads listening for events with scripts bb keeps running",
    commands: {
      list: cliCommand({
        summary: "List every thread that has a listener",
        options: jsonOption,
        run: async (input) => {
          const views = await Promise.all(store.listListeners().map((listener) => statusView(listener.threadId, { includeScript: false })));
          if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(views, null, 2) };
          return { exitCode: 0, stdout: views.length ? `${views.map(describe).join("\n\n")}\n` : "No threads are Always on.\n" };
        },
      }),
      status: cliCommand({
        summary: "Show a thread's listener and its state",
        positionals: threadPositional,
        options: jsonOption,
        run: async (input, ctx) => viewResult(await statusView(threadArg(input.positionals.thread, ctx), { includeScript: true }), input.options.json),
      }),
      events: cliCommand({
        summary: "Show recent events and the listener's stderr",
        positionals: threadPositional,
        options: { limit: { type: "integer", min: 1, max: 500, default: 50, description: "How many events" } },
        run: async (input, ctx) => ({ exitCode: 0, stdout: `${eventsText(threadArg(input.positionals.thread, ctx), input.options.limit ?? 50)}\n` }),
      }),
      items: cliCommand({
        summary: "List a thread's open items, with what is new or updated since they were last seen, or its --archived ones",
        positionals: threadPositional,
        options: {
          archived: { type: "boolean", description: "List closed items instead" },
          ...jsonOption,
        },
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          if (input.options.json) {
            const result = input.options.archived
              ? store.closedItems(threadId, { unseenOnly: false, limit: 500 })
              : { open: store.openItems(threadId), closedUnseen: store.closedItems(threadId, { unseenOnly: true, limit: 500 }) };
            return { exitCode: 0, stdout: JSON.stringify(result, null, 2) };
          }
          return { exitCode: 0, stdout: `${itemListText(threadId, input.options.archived ?? false)}\n` };
        },
      }),
      item: cliCommand({
        summary: "Show one item and its history, or change it with --title, --section, --body and --note, or --close it",
        positionals: [
          { name: "key", description: "The item's key, as `bb always-on items` shows", required: true },
          ...threadPositional,
        ],
        options: {
          title: { type: "string", description: "New title" },
          section: { type: "enum", values: ["needs-you", "worth-knowing"], description: "Move it to this section" },
          body: { type: "string", description: "New body in markdown" },
          note: { type: "string", description: "One line saying what changed (required for any change)" },
          close: { type: "boolean", description: "Close the item, moving it to the archive" },
          ...jsonOption,
        },
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          const key = input.positionals.key;
          const { title, section, body, note, close } = input.options;
          const parsedSection = section === undefined ? undefined : itemSectionSchema.parse(section);
          if (close || title !== undefined || parsedSection !== undefined || body !== undefined) {
            assertCanManage(ctx.threadId, threadId);
            applyItems(threadId, [close
              ? { op: "close", key, note }
              : { op: "set", key, title, section: parsedSection, body, note }], false);
          }
          const item = store.getItem(threadId, key);
          if (!item) return { exitCode: 1, stdout: `No item "${key}".\n` };
          const history = store.itemHistory(threadId, key);
          if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ item, history }, null, 2) };
          return { exitCode: 0, stdout: `${historyText(item, history)}\n` };
        },
      }),
      seen: cliCommand({
        summary: "Mark a thread's items as seen, all of them or the --item keys given",
        positionals: threadPositional,
        options: {
          item: { type: "string", repeatable: true, description: "Key of an item to mark seen (repeatable)" },
          ...jsonOption,
        },
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          const keys = input.options.item ?? [];
          if (keys.length === 0) markAllSeen(threadId);
          else {
            const items = keys.map((key) => {
              const item = store.getItem(threadId, key);
              if (!item) throw new PluginCliError(`No item "${key}".`, { code: "not_found" });
              return { key, revision: item.revision };
            });
            store.markItemsSeen(threadId, items);
          }
          publish(threadId);
          const counts = itemCounts(threadId);
          if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(counts, null, 2) };
          return { exitCode: 0, stdout: `${counts.open} open · ${counts.new} new · ${counts.updated} updated · ${counts.closed} closed unseen\n` };
        },
      }),
      set: cliCommand({
        summary: "Attach or replace a thread's listener script",
        positionals: threadPositional,
        options: {
          description: { type: "string", required: true, description: "What the listener watches, in plain words" },
          "script-file": { type: "string", required: true, description: "Absolute path to the script" },
          "script-machine": { type: "string", description: "Machine that has the script (default: the thread's machine)" },
          machine: { type: "string", description: "Machine to run the listener on (default: bb's primary machine)" },
          "run-in-place": { type: "boolean", description: "Run the script where it is instead of copying it" },
          cwd: { type: "string", description: "Working directory on the listener's machine" },
          arg: { type: "string", repeatable: true, description: "Argument passed to the script (repeatable)" },
          interpreter: { type: "string", description: "Interpreter command, space separated, e.g. \"python3 -u\"" },
          debounce: { type: "integer", min: 0, max: 3600, description: "Seconds of quiet before a burst of events is delivered (default 10)" },
          ...settingOptions,
          ...jsonOption,
        },
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          assertCanManage(ctx.threadId, threadId);
          const options = input.options;
          const scriptHostId = options["script-machine"]
            ? await resolveMachine(options["script-machine"])
            : await threadHostId(ctx.threadId ?? threadId);
          const view = await setListener({
            threadId,
            description: options.description,
            scriptPath: options["script-file"],
            scriptHostId,
            machine: options.machine,
            runInPlace: options["run-in-place"] ?? false,
            args: options.arg ?? [],
            cwd: options.cwd ?? null,
            interpreter: options.interpreter ? options.interpreter.split(" ").filter(Boolean) : null,
            debounceMs: options.debounce === undefined ? DEFAULT_DEBOUNCE_MS : options.debounce * 1000,
            settings: settingsFrom(options),
          });
          return viewResult(view, options.json);
        },
      }),
      configure: cliCommand({
        summary: "Change how a thread gets events and reports back, without touching its script",
        positionals: threadPositional,
        options: {
          ...settingOptions,
          debounce: { type: "integer", min: 0, max: 3600, description: "Seconds of quiet before a burst of events is delivered" },
          ...jsonOption,
        },
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          assertCanManage(ctx.threadId, threadId);
          const { debounce, json } = input.options;
          return viewResult(await configure(threadId, {
            ...settingsFrom(input.options),
            debounceMs: debounce === undefined ? undefined : debounce * 1000,
          }), json);
        },
      }),
      pause: cliCommand({
        summary: "Stop a listener without removing it",
        positionals: threadPositional,
        options: jsonOption,
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          assertCanManage(ctx.threadId, threadId);
          return viewResult(await setEnabled(threadId, false), input.options.json);
        },
      }),
      resume: cliCommand({
        summary: "Start a paused listener again",
        positionals: threadPositional,
        options: jsonOption,
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          assertCanManage(ctx.threadId, threadId);
          return viewResult(await setEnabled(threadId, true), input.options.json);
        },
      }),
      remove: cliCommand({
        summary: "Turn Always on off for a thread and forget its events",
        positionals: threadPositional,
        options: jsonOption,
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          assertCanManage(ctx.threadId, threadId);
          return viewResult(await removeListener(threadId), input.options.json);
        },
      }),
      setup: cliCommand({
        summary: "Open the setup chat for a thread, optionally sending what it should listen for",
        positionals: threadPositional,
        options: {
          request: { type: "string", description: "What the thread should keep an eye on", stdin: true },
          ...jsonOption,
        },
        run: async (input, ctx) => {
          const threadId = threadArg(input.positionals.thread, ctx);
          const setupThreadId = await openSetup(threadId);
          if (input.options.request?.trim()) {
            await bb.sdk.threads.send({
              threadId: setupThreadId,
              mode: "queue-if-active",
              input: [{ type: "text", text: input.options.request.trim(), mentions: [] }],
            });
          }
          if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ setupThreadId }, null, 2) };
          return {
            exitCode: 0,
            stdout: `Setup chat: ${setupThreadId}${input.options.request ? " (request sent)" : ""}\nFollow it with: bb thread wait ${setupThreadId} && bb thread output ${setupThreadId}\n`,
          };
        },
      }),
    },
  }));

  bb.log.info(`${PLUGIN_ID} ready`);
}
