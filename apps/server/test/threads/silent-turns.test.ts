import {
  events,
  getLatestThreadSequence,
  getThread,
  updateThread,
} from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  type AgentMessagePhase,
  type ThreadEventType,
} from "@bb/domain";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runThreadLifecycle } from "../../src/services/threads/lifecycle/finish.js";
import {
  getLatestTurnFinalOutput,
  isLatestTurnSilent,
} from "../../src/services/threads/turn-replies.js";
import {
  seedEvent,
  seedThreadFixture,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const TURN_ID = "turn-wake";
const READ_AT = 5;

interface Reply {
  phase?: AgentMessagePhase;
  text: string;
}

type Sender = "background" | "plugin" | "user";

async function finishTurn(
  harness: TestAppHarness,
  args: {
    damage?: (threadId: string) => void;
    from: readonly Sender[];
    replies: readonly Reply[];
  },
) {
  const { environment, thread } = seedThreadFixture(harness, {
    thread: { status: "active" },
  });
  updateThread(harness.db, harness.hub, thread.id, { lastReadAt: READ_AT });
  const attentionBefore = getThread(harness.db, thread.id)!.latestAttentionAt;
  const base = () => ({
    threadId: thread.id,
    environmentId: environment.id,
    providerThreadId: "provider-wake",
    sequence: getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
  });
  args.from.forEach((sender, index) => {
    const requestId = encodeClientTurnRequestIdNumber({ value: index + 1 });
    seedEvent(harness.deps, {
      ...base(),
      type: "client/turn/requested",
      scope: threadScope(),
      data: {
        direction: "outbound",
        requestId,
        input: [{ type: "text", text: "event", mentions: [] }],
        target: { kind: "new-turn" },
        execution: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          permissionMode: "full",
          source: "client/turn/requested",
        },
        initiator: "user",
        senderThreadId: null,
        background: sender === "background",
        ...(sender === "plugin" ? { originPluginId: "always-on" } : {}),
        request: { method: "turn/start", params: {} },
        source: "tell",
      },
    });
    seedTurnStarted(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      turnId: TURN_ID,
    });
    seedEvent(harness.deps, {
      ...base(),
      type: "turn/input/accepted",
      scope: turnScope(TURN_ID),
      data: { clientRequestId: requestId },
    });
  });
  args.replies.forEach((reply, index) =>
    seedEvent(harness.deps, {
      ...base(),
      type: "item/completed",
      scope: turnScope(TURN_ID),
      data: { item: { type: "agentMessage", id: `reply-${index}`, ...reply } },
    }),
  );
  seedEvent(harness.deps, {
    ...base(),
    type: "turn/completed",
    scope: turnScope(TURN_ID),
    data: { status: "completed" },
  });
  args.damage?.(thread.id);
  await runThreadLifecycle(harness.deps, thread.id, {
    type: "turn.completed",
    turnId: TURN_ID,
    status: "completed",
  });
  const after = getThread(harness.db, thread.id)!;
  expect(after.status).toBe("idle");
  expect(after.lastReadAt).toBe(READ_AT);
  return {
    announced: after.latestAttentionAt !== attentionBefore,
    output: getLatestTurnFinalOutput(harness.deps, thread.id),
    silent: isLatestTurnSilent(harness.deps, thread.id),
  };
}

const SILENT = { announced: false, output: null, silent: true };

describe("silent turns", () => {
  it.each<{
    name: string;
    from: Sender[];
    replies: Reply[];
    expected: { announced: boolean; output: string | null; silent: boolean };
  }>([
    {
      name: "a plugin wake-up answered ::silent",
      from: ["plugin"],
      replies: [{ text: "::silent\n", phase: "final" }],
      expected: SILENT,
    },
    {
      name: "a background send answered ::silent by a provider without phases",
      from: ["background"],
      replies: [{ text: "Checking the inbox." }, { text: "::silent" }],
      expected: SILENT,
    },
    {
      name: "narration before ::silent",
      from: ["plugin"],
      replies: [
        { text: "Checking the inbox.", phase: "commentary" },
        { text: "::silent", phase: "final" },
      ],
      expected: SILENT,
    },
    {
      name: "two wake-ups in one turn, both silent",
      from: ["plugin", "plugin"],
      replies: [
        { text: "::silent", phase: "final" },
        { text: "::silent", phase: "final" },
      ],
      expected: SILENT,
    },
    {
      name: "real news followed by a silent second wake-up",
      from: ["plugin", "plugin"],
      replies: [
        { text: "The build broke.", phase: "final" },
        { text: "::silent", phase: "final" },
      ],
      expected: { announced: true, output: "The build broke.", silent: false },
    },
    {
      name: "a person's message in the turn",
      from: ["plugin", "user"],
      replies: [{ text: "::silent", phase: "final" }],
      expected: { announced: true, output: null, silent: false },
    },
    {
      name: "a wake-up answered with a note above ::silent",
      from: ["plugin"],
      replies: [
        { text: "Sent already. Nothing to add.\n\n::silent", phase: "final" },
      ],
      expected: {
        announced: false,
        output: "Sent already. Nothing to add.",
        silent: true,
      },
    },
    {
      name: "a person's answer that ends with ::silent",
      from: ["plugin", "user"],
      replies: [{ text: "It is on Friday.\n\n::silent", phase: "final" }],
      expected: { announced: true, output: "It is on Friday.", silent: false },
    },
    {
      name: "real news followed by a note above ::silent",
      from: ["plugin", "plugin"],
      replies: [
        { text: "The build broke.", phase: "final" },
        { text: "Same failure again.\n::silent", phase: "final" },
      ],
      expected: { announced: true, output: "The build broke.", silent: false },
    },
    {
      name: "::silent inside a longer reply",
      from: ["plugin"],
      replies: [{ text: "Nothing new. ::silent", phase: "final" }],
      expected: {
        announced: true,
        output: "Nothing new. ::silent",
        silent: false,
      },
    },
  ])("$name", async ({ from, replies, expected }) => {
    await withTestHarness(async (harness) => {
      await expect(finishTurn(harness, { from, replies })).resolves.toEqual(
        expected,
      );
    });
  });
});

describe("turns with a stored event that cannot be read", () => {
  it.each<{
    name: string;
    type: ThreadEventType;
    damaged: { data?: string; providerThreadId?: null };
  }>([
    {
      name: "a reply without its provider thread",
      type: "item/completed",
      damaged: { providerThreadId: null },
    },
    {
      name: "an accepted input without its request",
      type: "turn/input/accepted",
      damaged: { data: JSON.stringify({ note: "private words" }) },
    },
    {
      name: "a request without its input",
      type: "client/turn/requested",
      damaged: {
        data: JSON.stringify({
          note: "private words",
          requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        }),
      },
    },
    {
      name: "a request that is not JSON",
      type: "client/turn/requested",
      damaged: { data: "private words" },
    },
  ])("completes and announces $name", async ({ type, damaged }) => {
    const logLines: string[] = [];
    await withTestHarness(
      { logSink: (line) => void logLines.push(line) },
      async (harness) => {
        const outcome = await finishTurn(harness, {
          damage: (threadId) =>
            harness.db
              .update(events)
              .set(damaged)
              .where(and(eq(events.threadId, threadId), eq(events.type, type)))
              .run(),
          from: ["plugin"],
          replies: [{ text: "::silent", phase: "final" }],
        });
        expect(outcome).toEqual({
          announced: true,
          output: null,
          silent: false,
        });
      },
    );
    expect(
      logLines.filter((line) => line.includes("cannot be read")),
    ).toHaveLength(1);
    expect(logLines.join("\n")).not.toContain("private words");
  });
});
