import { defineRpcContract } from "@get-bb/plugin-sdk";
import { PROJECT_ICON_BATCH_MAX } from "@bb-private/project-icon/projectIconBatch";
import { z } from "zod";

export const prioritySchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
]);
export type ProjectPriority = z.infer<typeof prioritySchema>;

const recentThreadSchema = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.number(),
  archived: z.boolean(),
});
export type RecentThread = z.infer<typeof recentThreadSchema>;

const gitKindSchema = z.enum(["ok", "missing", "not-git"]);

export const gitStateSchema = z.object({
  branch: z.string().nullable(),
  upstream: z.boolean(),
  dirty: z.number(),
  insertions: z.number(),
  deletions: z.number(),
  ahead: z.number(),
  behind: z.number(),
  remote: z.boolean(),
  upstreamAt: z.number().nullable(),
  upstreamSubject: z.string().nullable(),
  git: gitKindSchema,
});
export type GitState = z.infer<typeof gitStateSchema>;

const locationSchema = gitStateSchema.extend({
  git: z.enum([...gitKindSchema.options, "unknown"]),
  hostId: z.string(),
  hostName: z.string(),
  path: z.string(),
  offline: z.boolean(),
});
export type ProjectLocation = z.infer<typeof locationSchema>;

const projectGitSchema = z.object({
  id: z.string(),
  locations: z.array(locationSchema),
});
export type ProjectGit = z.infer<typeof projectGitSchema>;

const cardSchema = projectGitSchema.extend({
  name: z.string(),
  kind: z.enum(["personal", "standard"]),
  remote: z.string().nullable(),
  priority: prioritySchema,
  hidden: z.boolean(),
});

const machineSchema = z.object({
  hostId: z.string(),
  name: z.string(),
  platform: z.enum(["darwin", "linux", "wsl", "win32", "unknown"]).nullable(),
  connected: z.boolean(),
});
export type Machine = z.infer<typeof machineSchema>;

const syncStepSchema = z.object({
  hostName: z.string(),
  action: z.enum(["pull", "commit", "merge", "push", "publish"]),
  message: z.string().nullable(),
});
export type SyncStep = z.infer<typeof syncStepSchema>;

const removalStatusSchema = z.enum([
  "backed-up",
  "not-backed-up",
  "unsaved-work",
  "missing",
  "offline",
  "protected",
]);
export type RemovalStatus = z.infer<typeof removalStatusSchema>;

const removalPlanSchema = z.object({
  locations: z.array(
    z.object({
      hostId: z.string(),
      hostName: z.string(),
      path: z.string(),
      status: removalStatusSchema,
      detail: z.string(),
    }),
  ),
  canTrash: z.boolean(),
});
export type RemovalPlan = z.infer<typeof removalPlanSchema>;

const repoInputSchema = z.object({ path: z.string().min(1) }).strict();
const doneSchema = z.object({}).strict();
const iconOutputSchema = z.object({ dataUri: z.string().nullable() }).strict();

const iconsInputSchema = z
  .object({
    projectIds: z.array(z.string().min(1)).max(PROJECT_ICON_BATCH_MAX),
  })
  .strict();
const iconsOutputSchema = z
  .object({
    icons: z.array(
      z
        .object({
          projectId: z.string(),
          src: z.string().nullable(),
          unavailable: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();

export const projectBoardHostContract = defineRpcContract({
  inspectMany: {
    input: z
      .object({
        repos: z
          .array(
            z
              .object({
                path: z.string().min(1),
                maxFetchAgeMs: z.number().int().min(0),
              })
              .strict(),
          )
          .min(1)
          .max(500),
      })
      .strict(),
    output: z
      .object({
        results: z.array(
          z.union([
            z.object({ path: z.string(), state: gitStateSchema }).strict(),
            z.object({ path: z.string(), error: z.string() }).strict(),
          ]),
        ),
      })
      .strict(),
  },
  icon: { input: repoInputSchema, output: iconOutputSchema },
  stageAll: {
    input: repoInputSchema,
    output: z
      .object({ stat: z.string().nullable(), diff: z.string().nullable() })
      .strict(),
  },
  commit: {
    input: z
      .object({ path: z.string().min(1), message: z.string().min(1) })
      .strict(),
    output: doneSchema,
  },
  push: { input: repoInputSchema, output: doneSchema },
  pull: {
    input: z.object({ path: z.string().min(1), merge: z.boolean() }).strict(),
    output: doneSchema,
  },
  backupState: {
    input: repoInputSchema,
    output: z
      .object({
        exists: z.boolean(),
        protectedPath: z.boolean(),
        git: z.boolean(),
        remote: z.boolean(),
        dirty: z.number(),
        unpushed: z.number(),
        stashes: z.number(),
      })
      .strict(),
  },
  trash: { input: repoInputSchema, output: doneSchema },
});

export const projectBoardRpcContract = defineRpcContract({
  list: {
    input: z.object({}).strict(),
    output: z.object({
      cards: z.array(cardSchema),
      machines: z.array(machineSchema),
    }),
  },
  refresh: {
    input: z.object({ fetch: z.boolean() }).strict(),
    output: z.object({
      projects: z.array(projectGitSchema),
      machines: z.array(machineSchema),
    }),
  },
  icons: { input: iconsInputSchema, output: iconsOutputSchema },
  sync: {
    input: z
      .object({
        projectId: z.string().min(1),
        hostId: z.string().min(1).optional(),
        merge: z.boolean(),
      })
      .strict(),
    output: z.object({
      ok: z.boolean(),
      steps: z.array(syncStepSchema),
      error: z.string().nullable(),
    }),
  },
  removalPlan: {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: removalPlanSchema,
  },
  remove: {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
  archive: {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: z.object({
      archivedThreads: z.number().int().min(0),
      hidden: z.literal(true),
    }),
  },
  setPriority: {
    input: z
      .object({
        projectId: z.string().min(1),
        priority: prioritySchema,
      })
      .strict(),
    output: z.object({
      priority: prioritySchema,
      hidden: z.boolean(),
    }),
  },
  setHidden: {
    input: z
      .object({ projectId: z.string().min(1), hidden: z.boolean() })
      .strict(),
    output: z.object({ hidden: z.boolean() }),
  },
  recentThreads: {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: z.object({ threads: z.array(recentThreadSchema).max(5) }),
  },
});

export type ProjectCard = z.infer<typeof cardSchema>;
