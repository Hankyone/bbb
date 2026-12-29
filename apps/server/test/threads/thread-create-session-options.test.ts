import { upsertProjectExecutionDefaults } from "@bb/db";
import { threadSchema, threadScope, type Thread } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { installFakeGitWorktreeProvider } from "../helpers/environment-provider.js";
import { resolvePendingThreadSessionOptions } from "../../src/services/threads/thread-session-options.js";
import { appendThreadEvent } from "../../src/services/threads/thread-events.js";
import { availableModelFixture } from "../helpers/available-models.js";
import { registerProviderHostRpcResponder } from "../helpers/host-rpc.js";

function daybreakModel(
  model: string,
  daybreak: { value: boolean; fixed: boolean },
  isDefault = false,
) {
  return {
    ...availableModelFixture({ model, isDefault }),
    sessionOptions: [
      {
        type: "boolean" as const,
        id: "daybreak",
        label: "Daybreak",
        ...daybreak,
      },
    ],
  };
}

function registerDaybreakCatalog(
  harness: TestAppHarness,
  args: { hostId: string; sessionId: string },
) {
  registerProviderHostRpcResponder(harness, {
    hostId: args.hostId,
    sessionId: args.sessionId,
    restoreCommandCaptureAfterResponse: true,
    modelsByProviderId: {
      codex: {
        models: [
          daybreakModel("gpt-standard", { value: false, fixed: true }, true),
          daybreakModel("gpt-both", { value: false, fixed: false }),
        ],
        selectedOnlyModels: [
          daybreakModel("gpt-daybreak-only", { value: true, fixed: true }),
        ],
      },
    },
  });
}

async function startedOptions(harness: TestAppHarness, response: Response) {
  expect(response.status).toBe(201);
  const thread = threadSchema.parse(await readJson(response));
  const start = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.start" && command.threadId === thread.id,
  );
  if (start.command.type !== "thread.start") {
    throw new Error("expected a thread.start command");
  }
  return { thread, options: start.command.options };
}

async function startedModel(harness: TestAppHarness, response: Response) {
  return (await startedOptions(harness, response)).options.model;
}

function reportDaybreak(
  harness: TestAppHarness,
  thread: Thread,
  value: boolean,
) {
  appendThreadEvent(harness.deps, {
    threadId: thread.id,
    environmentId: thread.environmentId,
    type: "thread/extensionState/updated",
    scope: threadScope(),
    data: {
      providerThreadId: `provider-${thread.id}`,
      kind: "bb/session-options",
      payload: {
        options: [
          { type: "boolean", id: "daybreak", label: "Daybreak", value },
        ],
      },
    },
  });
}

async function createThread(
  harness: TestAppHarness,
  args: {
    hostId: string;
    projectId: string;
    sessionOptions?: unknown;
    model?: string | null;
    parentThreadId?: string;
  },
) {
  return harness.app.request("/api/v1/threads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      origin: "app",
      projectId: args.projectId,
      providerId: "codex",
      ...(args.model === null ? {} : { model: args.model ?? "gpt-5" }),
      input: [{ type: "text", text: "Start with my options" }],
      ...(args.sessionOptions === undefined
        ? {}
        : { sessionOptions: args.sessionOptions }),
      ...(args.parentThreadId === undefined
        ? {}
        : { parentThreadId: args.parentThreadId }),
      environment: {
        type: "host",
        hostId: args.hostId,
        workspace: {
          type: "managed-worktree",
          baseBranch: { kind: "default" },
        },
      },
    }),
  });
}

function seedWorkspace(harness: TestAppHarness, name: string) {
  const { host, session } = seedHostSession(harness.deps, {
    id: `host-${name}`,
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: `/tmp/${name}-project`,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/${name}-workspace`,
    status: "ready",
  });
  installFakeGitWorktreeProvider(
    () => ({
      action: "ready",
      environment: {
        type: "host",
        hostId: host.id,
        path: `/tmp/${name}-workspace`,
      },
    }),
    { locate: () => ({ path: `/tmp/${name}-workspace`, reuse: true }) },
  );
  return { host, session, project, environment };
}

describe("session options chosen when a thread is created", () => {
  it("sends the choices with the thread's first command, before the provider has reported any option", async () => {
    await withTestHarness(async (harness) => {
      const { host, project } = seedWorkspace(harness, "create-options");

      const response = await createThread(harness, {
        hostId: host.id,
        projectId: project.id,
        sessionOptions: { daybreak: true, mode: "plan" },
      });
      expect(response.status).toBe(201);
      const thread = threadSchema.parse(await readJson(response));

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );
      expect(
        start.command.type === "thread.start"
          ? start.command.options.sessionOptions
          : null,
      ).toEqual({ daybreak: true, mode: "plan" });
      expect(resolvePendingThreadSessionOptions(harness.db, thread.id)).toEqual(
        { daybreak: true, mode: "plan" },
      );
    });
  });

  it("sends nothing when no choice was made, and refuses a value that is neither text nor on/off", async () => {
    await withTestHarness(async (harness) => {
      const { host, project } = seedWorkspace(harness, "create-no-options");

      const plain = await createThread(harness, {
        hostId: host.id,
        projectId: project.id,
      });
      expect(plain.status).toBe(201);
      const thread = threadSchema.parse(await readJson(plain));
      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );
      expect(
        start.command.type === "thread.start" ? start.command.options : null,
      ).not.toHaveProperty("sessionOptions");

      const invalid = await createThread(harness, {
        hostId: host.id,
        projectId: project.id,
        sessionOptions: { daybreak: 1 },
      });
      expect(invalid.status).toBe(400);
    });
  });

  it("starts on a model that fits the chosen options when the caller left the model to bb, keeping a remembered model that fits", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, project } = seedWorkspace(
        harness,
        "create-options-default-model",
      );
      registerDaybreakCatalog(harness, {
        hostId: host.id,
        sessionId: session.id,
      });

      expect(
        await startedModel(
          harness,
          await createThread(harness, {
            hostId: host.id,
            projectId: project.id,
            model: null,
            sessionOptions: { daybreak: true },
          }),
        ),
      ).toBe("gpt-both");
      expect(
        await startedModel(
          harness,
          await createThread(harness, {
            hostId: host.id,
            projectId: project.id,
            model: null,
            sessionOptions: { daybreak: false },
          }),
        ),
      ).toBe("gpt-both");

      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "codex",
        model: "gpt-standard",
        serviceTier: "default",
        reasoningLevel: "low",
        permissionMode: "full",
      });
      expect(
        await startedModel(
          harness,
          await createThread(harness, {
            hostId: host.id,
            projectId: project.id,
            model: null,
            sessionOptions: { daybreak: true },
          }),
        ),
      ).toBe("gpt-both");
    });
  });

  it("refuses a model the caller named that cannot run with the chosen options, and names one that can", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, project } = seedWorkspace(
        harness,
        "create-options-explicit-model",
      );
      registerDaybreakCatalog(harness, {
        hostId: host.id,
        sessionId: session.id,
      });

      const refused = await createThread(harness, {
        hostId: host.id,
        projectId: project.id,
        model: "gpt-standard",
        sessionOptions: { daybreak: true },
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(await readJson(refused))).toContain(
        "gpt-standard cannot run with the chosen options: Turn off Daybreak to use this model. gpt-both can.",
      );

      expect(
        await startedModel(
          harness,
          await createThread(harness, {
            hostId: host.id,
            projectId: project.id,
            model: "gpt-daybreak-only",
            sessionOptions: { daybreak: true },
          }),
        ),
      ).toBe("gpt-daybreak-only");
      expect(
        await startedModel(
          harness,
          await createThread(harness, {
            hostId: host.id,
            projectId: project.id,
            model: "gpt-unlisted",
            sessionOptions: { daybreak: true },
          }),
        ),
      ).toBe("gpt-unlisted");
    });
  });

  it("starts a child thread with its parent's Daybreak unless the spawn chooses it or names a model that cannot run with it", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, project, environment } = seedWorkspace(
        harness,
        "create-options-child",
      );
      registerDaybreakCatalog(harness, {
        hostId: host.id,
        sessionId: session.id,
      });
      const spawnChild = (
        parentThreadId: string,
        args: { sessionOptions?: unknown; model?: string } = {},
      ) =>
        createThread(harness, {
          hostId: host.id,
          projectId: project.id,
          model: args.model ?? "gpt-both",
          parentThreadId,
          ...(args.sessionOptions === undefined
            ? {}
            : { sessionOptions: args.sessionOptions }),
        });

      const parent = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      reportDaybreak(harness, parent, true);

      const inherited = await startedOptions(
        harness,
        await spawnChild(parent.id),
      );
      expect(inherited.options.sessionOptions).toEqual({ daybreak: true });
      expect(
        resolvePendingThreadSessionOptions(harness.db, inherited.thread.id),
      ).toEqual({ daybreak: true });

      const chosen = await startedOptions(
        harness,
        await spawnChild(parent.id, { sessionOptions: { daybreak: false } }),
      );
      expect(chosen.options.sessionOptions).toEqual({ daybreak: false });

      const standard = await startedOptions(
        harness,
        await spawnChild(parent.id, { model: "gpt-standard" }),
      );
      expect(standard.options.model).toBe("gpt-standard");
      expect(standard.options).not.toHaveProperty("sessionOptions");

      const plainParent = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const plainChild = await startedOptions(
        harness,
        await spawnChild(plainParent.id),
      );
      expect(plainChild.options).not.toHaveProperty("sessionOptions");
    });
  });
});
