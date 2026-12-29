import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export { PANEL_ACTION_ID, PLUGIN_ID, REALTIME_CHANNEL, SKILL_NAME, TOOL_NAME } from "./constants.ts";

export const scriptSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("copy"), name: z.string().min(1), content: z.string() }).strict(),
  z.object({ kind: z.literal("path"), path: z.string().min(1) }).strict(),
]);
export type ScriptSource = z.infer<typeof scriptSourceSchema>;

export const desiredListenerSchema = z.object({
  threadId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  source: scriptSourceSchema,
  interpreter: z.array(z.string().min(1)).nullable(),
  args: z.array(z.string()),
  cwd: z.string().min(1).nullable(),
}).strict();
export type DesiredListener = z.infer<typeof desiredListenerSchema>;

export const listenerStateSchema = z.enum(["starting", "running", "restarting", "crashing"]);
export type ListenerState = z.infer<typeof listenerStateSchema>;

export const listenerStatusSchema = z.object({
  state: listenerStateSchema,
  revision: z.number().int(),
  pid: z.number().int().nullable(),
  startedAt: z.number().nullable(),
  restarts: z.number().int(),
  nextStartAt: z.number().nullable(),
  lastExit: z.object({ code: z.number().nullable(), signal: z.string().nullable(), at: z.number() }).nullable(),
  error: z.string().nullable(),
  stderrTail: z.array(z.string()),
  folder: z.string(),
}).strict();
export type ListenerStatus = z.infer<typeof listenerStatusSchema>;

export const outboxItemSchema = z.object({
  seq: z.number().int().positive(),
  at: z.number(),
  id: z.string().nullable(),
  text: z.string(),
}).strict();
export type OutboxItem = z.infer<typeof outboxItemSchema>;

export const ackSchema = z.object({ epoch: z.string(), seq: z.number().int().nonnegative() }).strict();
export type Ack = z.infer<typeof ackSchema>;

export const hostSyncOutputSchema = z.object({
  dataDir: z.string(),
  listeners: z.record(z.string(), listenerStatusSchema),
  outboxes: z.record(z.string(), z.object({ epoch: z.string(), items: z.array(outboxItemSchema) }).strict()),
}).strict();
export type HostSyncOutput = z.infer<typeof hostSyncOutputSchema>;

export const hostContract = defineRpcContract({
  sync: {
    input: z.object({
      listeners: z.array(desiredListenerSchema),
      acks: z.record(z.string(), ackSchema),
    }).strict(),
    output: hostSyncOutputSchema,
  },
});

export const hostSignals = {
  pending: { payload: z.object({ threadId: z.string() }).strict() },
} as const;

export const threadInputSchema = z.object({ threadId: z.string().min(1) }).strict();

export const viewStateSchema = z.enum([
  "off", "paused", "waiting", "starting", "running", "restarting", "crashing",
]);
export type ViewState = z.infer<typeof viewStateSchema>;

export const updatesModeSchema = z.enum(["chat", "list"]);
export type UpdatesMode = z.infer<typeof updatesModeSchema>;

export const itemSectionSchema = z.enum(["needs-you", "worth-knowing"]);
export type ItemSection = z.infer<typeof itemSectionSchema>;

export const revisionKindSchema = z.enum(["created", "updated", "closed", "reopened"]);
export type RevisionKind = z.infer<typeof revisionKindSchema>;

export const ITEM_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const itemCountsSchema = z.object({
  open: z.number().int(),
  new: z.number().int(),
  updated: z.number().int(),
  closed: z.number().int(),
}).strict();
export type ItemCounts = z.infer<typeof itemCountsSchema>;

export const itemViewSchema = z.object({
  key: z.string(),
  section: itemSectionSchema,
  title: z.string(),
  body: z.string(),
  revision: z.number().int(),
  seenRevision: z.number().int(),
  kind: revisionKindSchema,
  note: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  closedAt: z.number().nullable(),
}).strict();
export type ItemView = z.infer<typeof itemViewSchema>;

export const revisionViewSchema = z.object({
  revision: z.number().int(),
  kind: revisionKindSchema,
  section: itemSectionSchema,
  title: z.string(),
  body: z.string(),
  note: z.string().nullable(),
  at: z.number(),
}).strict();
export type RevisionView = z.infer<typeof revisionViewSchema>;

export const eventViewSchema = z.object({ at: z.number(), text: z.string(), delivered: z.boolean() }).strict();

export const statusViewSchema = z.object({
  threadId: z.string(),
  state: viewStateSchema,
  description: z.string().nullable(),
  machine: z.object({ id: z.string(), name: z.string(), connected: z.boolean() }).nullable(),
  script: z.object({ name: z.string(), location: z.string(), content: z.string().nullable() }).nullable(),
  startedAt: z.number().nullable(),
  restarts: z.number().int(),
  error: z.string().nullable(),
  stderrTail: z.array(z.string()),
  lastEventAt: z.number().nullable(),
  lastWake: z.object({ at: z.number(), attention: z.boolean(), eventCount: z.number().int() }).nullable(),
  updates: updatesModeSchema,
  steer: z.boolean(),
  debounceMs: z.number().int().nonnegative(),
  items: itemCountsSchema,
  pendingEvents: z.number().int(),
  recentEvents: z.array(eventViewSchema),
  setupThreadId: z.string().nullable(),
}).strict();
export type StatusView = z.infer<typeof statusViewSchema>;

export const rpcContract = defineRpcContract({
  status: { input: threadInputSchema, output: statusViewSchema },
  listStates: {
    input: z.object({}).strict(),
    output: z.array(z.object({ threadId: z.string(), state: viewStateSchema }).strict()),
  },
  items: {
    input: threadInputSchema,
    output: z.object({
      open: z.array(itemViewSchema),
      closedUnseen: z.array(itemViewSchema),
      archived: z.number().int(),
    }).strict(),
  },
  archive: {
    input: z.object({ threadId: z.string().min(1), limit: z.number().int().min(1).max(500) }).strict(),
    output: z.array(itemViewSchema),
  },
  itemHistory: {
    input: z.object({ threadId: z.string().min(1), key: z.string().min(1) }).strict(),
    output: z.array(revisionViewSchema),
  },
  markSeen: {
    input: z.object({
      threadId: z.string().min(1),
      items: z.array(z.object({ key: z.string().min(1), revision: z.number().int().positive() }).strict()).max(1000),
    }).strict(),
    output: itemCountsSchema,
  },
  openSetup: { input: threadInputSchema, output: z.object({ setupThreadId: z.string() }).strict() },
  configure: {
    input: z.object({
      threadId: z.string().min(1),
      updates: updatesModeSchema.optional(),
      steer: z.boolean().optional(),
    }).strict(),
    output: statusViewSchema,
  },
  pause: { input: threadInputSchema, output: statusViewSchema },
  resume: { input: threadInputSchema, output: statusViewSchema },
  remove: { input: threadInputSchema, output: statusViewSchema },
});
