import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const USAGE_CHANNEL = "usage:snapshot";
export const ROUTING_CHANNEL = "usage:routing";

export const claudeRoutingSchema = z.object({
  state: z.enum(["primary", "backup", "unknown"]),
  primaryAccountLabel: z.string().nullable(),
  accountLabel: z.string().nullable(),
  lastUsedAt: z.number().int().nonnegative().nullable(),
}).strict();

export type ClaudeRouting = z.infer<typeof claudeRoutingSchema>;

const costSchema = z.object({
  usedUsdCents: z.number(),
  limitUsdCents: z.number().nullable(),
}).strict();

const windowSchema = z.object({
  label: z.string(),
  usedPercent: z.number().nullable(),
  resetsAt: z.string().nullable(),
  cost: costSchema.nullable(),
  detail: z.string().nullable(),
}).strict();

const promoModelSchema = z.object({
  id: z.string(),
  label: z.string(),
  note: z.string(),
}).strict();

const accountSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
}).strict();

const rowSchema = z.object({
  providerId: z.string(),
  label: z.string(),
  account: accountSchema.nullable(),
  source: z.string(),
  status: z.enum(["ok", "no_subscription", "not_installed", "unauthenticated", "expired", "error"]),
  planLabel: z.string().nullable(),
  windows: z.array(windowSchema),
  message: z.string().nullable(),
  stale: z.boolean(),
  refreshing: z.boolean(),
  fetchedAt: z.number().nullable(),
  promoModels: z.array(promoModelSchema),
}).strict();

const snapshotSchema = z.object({
  fetchedAt: z.number(),
  refreshing: z.boolean(),
  rows: z.array(rowSchema),
}).strict();

export const usageRpcContract = defineRpcContract({
  claudeRouting: {
    input: z.object({}).strict(),
    output: claudeRoutingSchema,
  },
  snapshot: {
    input: z.object({}).strict(),
    output: snapshotSchema,
  },
  refresh: {
    input: z.object({}).strict(),
    output: snapshotSchema,
  },
});

export type UsageWindow = z.infer<typeof windowSchema>;
export type UsageRow = z.infer<typeof rowSchema>;
export type UsageSnapshot = z.infer<typeof snapshotSchema>;
