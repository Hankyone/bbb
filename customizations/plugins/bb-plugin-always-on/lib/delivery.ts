import { TOOL_NAME } from "./constants.ts";
import type { UpdatesMode } from "./contract.ts";

export const DEFAULT_DEBOUNCE_MS = 10_000;
export const MAX_EVENTS_PER_WAKE = 40;
export const MAX_WAKE_CHARS = 24_000;
export const STALE_WAKE_MS = 6 * 60 * 60_000;

export const ITEM_GUIDANCE = [
  "The user follows this thread through its items, a list in the Always on side panel. Each item is one topic with its own history:",
  'a short title, a body of a few sentences or bullets, and a section, "needs-you" (decisions, questions and things waiting on the user) or "worth-knowing".',
  'Add an item (op "set" with a new key) when something new comes up.',
  'When a topic moves on, update its existing item (op "set", same key, only the fields that change) instead of adding another, with a note: one line saying what changed. The user reads these notes as the item\'s history.',
  'Close an item (op "close" with a note saying why) once it is resolved or no longer matters; it moves to the archive. Setting a closed key again reopens it.',
  "Leave unchanged items alone. Keep each item short and name the people and places involved.",
].join(" ");

export const CHAT_GUIDANCE = [
  "The user follows this thread by reading what you write in it, and never sees the events themselves.",
  "Handle anything you can and should take care of yourself.",
  "When something is worth telling them, end your turn with a short message that makes sense on its own: what happened, who and where, what you did about it, and what they need to decide.",
  "Say only what is new since your last message; don't repeat what is still open unless it changed or is now urgent.",
  "When there is nothing they need to know, make ::silent your whole reply: bb then shows nothing and does not notify them.",
  "That includes things they did or wrote themselves, unless they missed something, got something wrong, or left something that needs them.",
  "Never write that there is nothing new, and never answer a message from the user with ::silent.",
  "Events can also arrive while you work. If one changes or cancels what you are doing, adjust or stop; otherwise handle it and carry on, and finish any reply you owe the user.",
].join(" ");

export type DeliveryMode = "start" | "steer" | "wait";

export function deliveryMode(args: { threadStatus: string; steer: boolean; hasOpenWake: boolean }): DeliveryMode {
  if (args.threadStatus === "active") return args.steer ? "steer" : "wait";
  if (args.threadStatus === "starting" || args.threadStatus === "stopping") return "wait";
  return args.hasOpenWake ? "wait" : "start";
}

export interface ItemLike {
  key: string;
  section: string;
  title: string;
  body: string;
}

export function formatItems(open: readonly ItemLike[], recentlyClosed: readonly ItemLike[]): string {
  const lines = open.length === 0 ? ["There are no open items yet."] : [
    "Open items (key [section] title, then body):",
    ...open.map((item) => {
      const body = item.body ? `\n${item.body.split(/\r?\n/).map((line) => `  ${line}`).join("\n")}` : "";
      return `- ${item.key} [${item.section}] ${item.title}${body}`;
    }),
  ];
  if (recentlyClosed.length > 0) {
    lines.push("", "Recently closed (set the same key to reopen one):", ...recentlyClosed.map((item) => `- ${item.key}: ${item.title}`));
  }
  return lines.join("\n");
}

export interface PendingEventLike {
  text: string;
  occurredAt: number;
  receivedAt: number;
}

export interface ReadStateLike {
  lastReadAt: number | null;
  latestAttentionAt: number | null;
}

export type WakeInput = Array<{ type: "text"; text: string; mentions: []; visibility: "agent-only" }>;

export function maxWaitMs(debounceMs: number): number {
  return Math.max(60_000, debounceMs * 6);
}

export function dueAt(pending: readonly PendingEventLike[], debounceMs: number): number | null {
  if (pending.length === 0) return null;
  const newest = Math.max(...pending.map((event) => event.receivedAt));
  const oldest = Math.min(...pending.map((event) => event.receivedAt));
  return Math.min(newest + debounceMs, oldest + maxWaitMs(debounceMs));
}

export function isDue(pending: readonly PendingEventLike[], debounceMs: number, now: number): boolean {
  const at = dueAt(pending, debounceMs);
  return at !== null && now >= at;
}

export function isUnread(thread: ReadStateLike): boolean {
  if (thread.latestAttentionAt === null) return false;
  return thread.lastReadAt === null || thread.lastReadAt < thread.latestAttentionAt;
}

function clock(at: number, timeZone: string | undefined): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });
}

export function formatWake(args: {
  threadId: string;
  description: string;
  machineName: string;
  updates: UpdatesMode;
  steered: boolean;
  firstWake: boolean;
  events: readonly PendingEventLike[];
  items: readonly ItemLike[];
  recentlyClosed: readonly ItemLike[];
  timeZone?: string;
}): WakeInput {
  const { events } = args;
  const parts: string[] = [];
  let used = 0;
  for (const event of events.slice(0, MAX_EVENTS_PER_WAKE)) {
    const part = `[${clock(event.occurredAt, args.timeZone)}] ${event.text}`;
    if (used + part.length > MAX_WAKE_CHARS && parts.length > 0) break;
    parts.push(part.slice(0, MAX_WAKE_CHARS));
    used += part.length;
  }
  const omitted = events.length - parts.length;
  if (omitted > 0) parts.push(`…and ${omitted} more. Run \`bb always-on events ${args.threadId}\` to see them all.`);
  const count = events.length === 1 ? "1 new event" : `${events.length} new events`;
  if (args.updates === "chat") {
    const lead = args.steered
      ? `Always on: ${count} while you work. Finish any reply you owe the user; if you owe none and there is nothing to tell them, reply ::silent.`
      : `Always on: ${count}. Reply ::silent if there is nothing to tell the user.`;
    return [{ type: "text", text: [lead, ...(args.firstWake ? [CHAT_GUIDANCE] : []), ...parts].join("\n\n"), mentions: [], visibility: "agent-only" }];
  }
  const text = [
    `Always on ${args.steered ? "update while you work" : "wake-up"}: ${count} from this thread's listener ("${args.description.replaceAll('"', "'")}", a script on ${args.machineName}). The user does not see this message.`,
    "",
    parts.join("\n\n"),
    "",
    "What to do:",
    ...(args.steered
      ? ["- You are in the middle of a turn. If an event changes or cancels what you are doing, adjust or stop now. Otherwise handle it and carry on."]
      : []),
    "- Handle anything you can and should take care of yourself.",
    ...listInstructions(args.items, args.recentlyClosed),
  ].join("\n");
  return [{ type: "text", text, mentions: [], visibility: "agent-only" }];
}

function listInstructions(items: readonly ItemLike[], recentlyClosed: readonly ItemLike[]): string[] {
  return [
    `- If this changes what the user needs to care about, change the items with the ${TOOL_NAME} tool (action "items" with changes). ${ITEM_GUIDANCE}`,
    "- Set attention: true when an item is new or really changed in a way the user has not seen yet. Leave it false when nothing new happened or you only tidied wording; then the user is not notified.",
    "- Do not write a chat reply: end your turn without text. Everything the user should see goes in the items.",
    "",
    formatItems(items, recentlyClosed),
  ];
}
