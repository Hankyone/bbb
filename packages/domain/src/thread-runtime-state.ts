import { z } from "zod";
import { threadFailureKindSchema } from "./thread-failure-kind.js";
import { threadStatusValues } from "./thread-status.js";

const threadRuntimeDisplayStatusValues = [
  ...threadStatusValues,
  "provisioning",
  "waiting-for-host",
] as const;

export const threadRuntimeDisplayStatusSchema = z.enum(
  threadRuntimeDisplayStatusValues,
);

export const threadExecutionStateSchema = z.object({
  phase: z.enum([
    "waiting",
    "thinking",
    "working",
    "responding",
    "retrying",
    "compacting",
  ]),
  startedAt: z.number(),
  detail: z.string().nullable(),
  attempt: z.number().int().positive().nullable(),
  maxAttempts: z.number().int().positive().nullable(),
  retryAt: z.number().nullable(),
  compactionStartedAt: z.number().nullable(),
});

export const threadRuntimeStateSchema = z.object({
  displayStatus: threadRuntimeDisplayStatusSchema,
  execution: threadExecutionStateSchema.optional(),
  failure: threadFailureKindSchema.nullable(),
});

export const threadActivityStateSchema = z.object({
  activeWorkflowCount: z.number().int().nonnegative(),
  activeBackgroundAgentCount: z.number().int().nonnegative(),
  activeBackgroundCommandCount: z.number().int().nonnegative(),
  activePlanModeCount: z.number().int().nonnegative(),
});
