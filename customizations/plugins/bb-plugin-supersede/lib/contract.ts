import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const pendingSchema = z.object({
  threadId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  projectId: z.string().trim().min(1).nullable(),
});

export const supersedeRpcContract = defineRpcContract({
  attach: {
    input: pendingSchema,
    output: z.object({
      ok: z.boolean(),
      threadId: z.string(),
      title: z.string(),
    }),
  },
  status: {
    input: z.object({}).strict(),
    output: z.object({
      pending: pendingSchema.extend({
        attachedAt: z.number(),
      }).nullable(),
    }),
  },
  cancel: {
    input: z.object({}).strict(),
    output: z.object({ ok: z.boolean() }),
  },
});
