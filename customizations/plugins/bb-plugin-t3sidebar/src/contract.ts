import { defineRpcContract } from "@get-bb/plugin-sdk";
import { PROJECT_ICON_BATCH_MAX } from "@bb-private/project-icon/projectIconBatch";
import { z } from "zod";
import { projectIconChoiceSchema } from "./projectIconChoice";
import {
  sidebarPreferencesSchema,
  sidebarPreferenceChangeSchema,
} from "./preferences";

const threadIdSchema = z.object({ threadId: z.string().trim().min(1) });

export const t3sidebarRpcContract = defineRpcContract({
  getProjectIconChoice: {
    input: z.object({ projectId: z.string().trim().min(1) }).strict(),
    output: z.object({ icon: projectIconChoiceSchema.nullable() }),
  },
  setProjectIcon: {
    input: z
      .object({
        projectId: z.string().trim().min(1),
        icon: projectIconChoiceSchema.nullable(),
      })
      .strict(),
    output: z.object({ icon: projectIconChoiceSchema.nullable() }),
  },
  getPreferences: { input: z.object({}), output: sidebarPreferencesSchema },
  setPreference: {
    input: sidebarPreferenceChangeSchema,
    output: sidebarPreferencesSchema,
  },
  moveThread: {
    input: z
      .object({
        threadId: z.string().min(1),
        parentThreadId: z.string().min(1).nullable(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  listLifecycle: {
    input: z.object({}),
    output: z.object({
      rows: z.array(
        z.object({
          threadId: z.string(),
          settledAt: z.number().nullable(),
          snoozedUntil: z.number().nullable(),
          snoozedAt: z.number().nullable(),
        }),
      ),
      settledThreads: z
        .array(
          z.object({
            id: z.string(),
            projectId: z.string(),
            title: z.string().nullable().optional().default(null),
            titleFallback: z.string().nullable().optional().default(null),
            parentThreadId: z.string().nullable().optional().default(null),
            providerId: z.string(),
            createdAt: z.number(),
            updatedAt: z.number(),
            latestAttentionAt: z.number(),
            parkedAt: z.number().optional(),
          }),
        )
        .default([]),
    }),
  },
  settle: { input: threadIdSchema, output: z.object({ ok: z.boolean() }) },
  unsettle: { input: threadIdSchema, output: z.object({ ok: z.boolean() }) },
  snooze: {
    input: z.object({
      threadId: z.string().trim().min(1),
      snoozedUntil: z.number().int().positive(),
    }),
    output: z.object({ ok: z.boolean() }),
  },
  unsnooze: { input: threadIdSchema, output: z.object({ ok: z.boolean() }) },
  openThreadInFinder: {
    input: threadIdSchema,
    output: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
    }),
  },
  retitleThreads: {
    input: z
      .object({
        threadIds: z.array(z.string().trim().min(1)).min(1).max(200),
      })
      .strict(),
    output: z.object({
      results: z.array(
        z.object({
          threadId: z.string(),
          title: z.string().nullable(),
          error: z.string().nullable(),
        }),
      ),
      skippedFrozen: z.array(z.string()),
    }),
  },
  listFrozenTitles: {
    input: z.object({}).strict(),
    output: z.object({ threadIds: z.array(z.string()) }),
  },
  setTitleFrozen: {
    input: z
      .object({ threadId: z.string().trim().min(1), frozen: z.boolean() })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  getProjectIcon: {
    input: z.object({
      projectId: z.string().trim().min(1).optional(),
      projectPath: z.string().optional(),
    }),
    output: z.object({
      dataUri: z.string().nullable(),
      svgData: z.string().nullable(),
      kind: z.string(),
    }),
  },
  getProjectIcons: {
    input: z
      .object({
        projectIds: z
          .array(z.string().trim().min(1))
          .max(PROJECT_ICON_BATCH_MAX),
      })
      .strict(),
    output: z.object({
      icons: z.array(
        z.object({
          projectId: z.string(),
          src: z.string().nullable(),
          unavailable: z.boolean(),
        }),
      ),
    }),
  },
  listProjectIcons: {
    input: z.object({}),
    output: z.object({
      projects: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          dataUri: z.string().nullable(),
        }),
      ),
    }),
  },
});

export const LIFECYCLE_CHANNEL = "lifecycle";
export const FROZEN_TITLES_CHANNEL = "frozen-titles";
