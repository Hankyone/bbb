import {
  advanceThreadCompaction,
  promptHistoryEntries,
  type ThreadCompactionPosition,
} from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  type PromptHistoryEntry,
  type PromptInput,
} from "@bb/domain";
import { expect, it } from "vitest";
import { emitThreadWrite } from "../../src/services/plugins/plugin-thread-writes.js";
import {
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("reads a message from its event, also once that event is compressed", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps, { id: "host-history" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: "/tmp/history",
    });
    const thread = seedThread(harness.deps, { projectId: project.id });
    const input: PromptInput[] = [
      {
        type: "text",
        text: `caf\u00e9 "quoted" ${"word ".repeat(2_000)}`,
        mentions: [],
      },
    ];
    seedEvent(harness.deps, {
      threadId: thread.id,
      sequence: 1,
      type: "client/turn/requested",
      scope: threadScope(),
      data: {
        direction: "outbound",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        input,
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
        request: { method: "turn/start", params: {} },
        source: "tell",
      },
    });
    harness.db.transaction((tx) =>
      emitThreadWrite(tx, "messageSent", () => ({
        threadId: thread.id,
        projectId: project.id,
        parentThreadId: null,
        sequence: 1,
        opening: false,
        initiator: "user",
        input,
        hostId: null,
      })),
    );
    const read = () =>
      harness.deps.promptHistory.use<PromptHistoryEntry[]>((history) =>
        history.ofThread(thread.id),
      );
    const stored = () =>
      harness.db.select().from(promptHistoryEntries).all()[0]?.input;

    expect(stored()).toBe("");
    expect(await read()).toMatchObject([{ input }]);

    let position: ThreadCompactionPosition | null = {
      afterKey: 0,
      step: "events",
      threadId: thread.id,
    };
    while (position !== null)
      position = advanceThreadCompaction(harness.db, position, Date.now());
    const packed = harness.db.$client
      .prepare("SELECT count(*) AS n FROM event_payloads")
      .get();
    expect(packed).toEqual({ n: 1 });
    expect(await read()).toMatchObject([{ input }]);
  });
});
