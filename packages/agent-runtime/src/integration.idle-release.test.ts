import { describe, expect, it } from "vitest";
import {
  cleanup,
  createTestRuntime,
  newThreadId,
  resolveRuntimeOptions,
  waitForThreadTurnCompleted,
} from "./test/runtime-integration-harness.js";
import { promptTextInput } from "./test/prompt-input.js";

describe("Codex idle session handoff", () => {
  it("releases the native writer so another runtime can resume the same session", async () => {
    const first = createTestRuntime("codex");
    const second = createTestRuntime("codex", { workspacePath: first.tmpDir });
    const threadId = newThreadId();
    try {
      const options = await resolveRuntimeOptions({
        ctx: first,
        providerId: "codex",
        preset: "full",
      });
      const { providerThreadId } = await first.runtime.startThread({
        environmentId: "env-1",
        projectId: "test-project",
        threadId,
        providerId: "codex",
        options,
      });
      await first.runtime.runTurn({
        clientRequestId: "creq_2222222272",
        threadId,
        input: [promptTextInput({ text: "Reply only with HANDOFF_OK." })],
        options,
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
      });
      await waitForThreadTurnCompleted({
        ctx: first,
        threadId,
        label: "persisted session ready for handoff",
      });
      const result = await first.runtime.reapIdleProviderSessions({
        threadIds: [threadId],
        idleForMs: 0,
        nowMs: Date.now(),
      });
      expect(result.reapedSessions).toEqual([
        expect.objectContaining({ threadId, providerThreadId }),
      ]);
      expect(first.runtime.listRunningProviders()).toEqual([]);
      await second.runtime.resumeThread({
        environmentId: "env-1",
        projectId: "test-project",
        threadId,
        providerId: "codex",
        providerThreadId,
        options,
      });
      expect(
        second.runtime.getProviderSession(threadId)?.providerThreadId,
      ).toBe(providerThreadId);
      expect(second.events.some((event) => event.type === "turn/started")).toBe(
        false,
      );
    } finally {
      await first.runtime.shutdown();
      await second.runtime.shutdown();
      cleanup(first);
    }
  });
});
