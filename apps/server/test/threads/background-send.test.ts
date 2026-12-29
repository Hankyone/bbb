import { listQueuedThreadMessages } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { turnRequestEventDataSchema } from "@bb/domain";
import { sendMessageResponseSchema } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import { sendQueuedMessage } from "../../src/services/threads/queued-messages.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function seedIdleThread(
  harness: TestAppHarness,
  args: { value: number; providerSession: boolean },
): string {
  const { host } = seedHostSession(harness.deps, {
    id: `host-background-send-${args.value}`,
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: `/tmp/background-send-${args.value}`,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/background-send-${args.value}`,
    status: "ready",
  });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });
  if (args.providerSession) {
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: `provider-background-send-${args.value}`,
      threadId: thread.id,
    });
  }
  return thread.id;
}

async function postSend(
  harness: TestAppHarness,
  threadId: string,
  body: Record<string, unknown>,
) {
  const response = await harness.app.request(
    `/api/v1/threads/${threadId}/send`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        input: textInput("check in"),
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        ...body,
      }),
    },
  );
  expect(response.status).toBe(200);
  return sendMessageResponseSchema.parse(await readJson(response));
}

function turnRequestBackgrounds(
  harness: TestAppHarness,
  threadId: string,
): (boolean | undefined)[] {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map(
      (event) =>
        turnRequestEventDataSchema.parse(JSON.parse(event.data)).background,
    );
}

describe("background sends", () => {
  it("records the flag on the turn request of an immediate send", async () => {
    await withTestHarness(async (harness) => {
      const background = seedIdleThread(harness, {
        value: 1,
        providerSession: true,
      });
      const ordinary = seedIdleThread(harness, {
        value: 2,
        providerSession: true,
      });

      const seededBackground = turnRequestBackgrounds(
        harness,
        background,
      ).length;
      const seededOrdinary = turnRequestBackgrounds(harness, ordinary).length;

      await expect(
        postSend(harness, background, { mode: "start", background: true }),
      ).resolves.toMatchObject({ delivery: "sent" });
      await expect(
        postSend(harness, ordinary, { mode: "start" }),
      ).resolves.toMatchObject({ delivery: "sent" });

      expect(
        turnRequestBackgrounds(harness, background).slice(seededBackground),
      ).toEqual([true]);
      expect(
        turnRequestBackgrounds(harness, ordinary).slice(seededOrdinary),
      ).toEqual([false]);
    });
  });

  it.each([
    { path: "the idle drain", providerSession: true, value: 3 },
    { path: "the dispatch checkpoint", providerSession: false, value: 4 },
  ])(
    "keeps the flag on a queued send until $path dispatches it",
    async ({ providerSession, value }) => {
      await withTestHarness(async (harness) => {
        const threadId = seedIdleThread(harness, { value, providerSession });
        const seeded = turnRequestBackgrounds(harness, threadId).length;

        const response = await postSend(harness, threadId, {
          mode: "queue-if-active",
          background: true,
          sendAt: Date.now() + 60 * 60 * 1000,
        });

        expect(response.delivery).toBe("queued");
        const [row] = listQueuedThreadMessages(harness.db, threadId);
        expect(row?.background).toBe(true);
        expect(turnRequestBackgrounds(harness, threadId)).toHaveLength(seeded);

        await sendQueuedMessage(harness.deps, {
          claimPolicy: { kind: "explicit-send" },
          mode: "auto",
          queuedMessageId: row!.id,
          threadId,
        });

        expect(listQueuedThreadMessages(harness.db, threadId)).toEqual([]);
        expect(turnRequestBackgrounds(harness, threadId).slice(seeded)).toEqual(
          [true],
        );
      });
    },
  );

  it("does not mark a queued ordinary send as background", async () => {
    await withTestHarness(async (harness) => {
      const threadId = seedIdleThread(harness, {
        value: 5,
        providerSession: true,
      });
      const seeded = turnRequestBackgrounds(harness, threadId).length;

      await postSend(harness, threadId, {
        mode: "queue-if-active",
        sendAt: Date.now() + 60 * 60 * 1000,
      });
      const [row] = listQueuedThreadMessages(harness.db, threadId);
      expect(row?.background).toBe(false);

      await sendQueuedMessage(harness.deps, {
        claimPolicy: { kind: "explicit-send" },
        mode: "auto",
        queuedMessageId: row!.id,
        threadId,
      });

      expect(turnRequestBackgrounds(harness, threadId).slice(seeded)).toEqual([
        false,
      ]);
    });
  });
});
