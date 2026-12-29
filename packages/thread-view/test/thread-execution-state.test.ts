import { describe, expect, it } from "vitest";
import type { ThreadEvent } from "@bb/domain";
import { extractThreadExecutionState } from "../src/thread-execution-state.js";

const base = {
  threadId: "thread",
  providerThreadId: "provider",
  scope: { kind: "turn", turnId: "turn" },
} as const;
const start: ThreadEvent = { ...base, type: "turn/started" };
const compact: ThreadEvent = {
  ...base,
  type: "item/started",
  item: { id: "compact", type: "contextCompaction" },
};
const retry: ThreadEvent = {
  ...base,
  type: "provider/error",
  message: "Timeout",
  willRetry: true,
  retry: { attempt: 2, maxAttempts: 8, delayMs: 6000 },
};
function project(events: ThreadEvent[]) {
  return extractThreadExecutionState(
    events.map((event, seq) => ({
      event,
      meta: { id: `e${seq}`, seq, createdAt: seq * 1000 },
    })),
  );
}

describe("thread execution status", () => {
  it("clears retries when an existing response stream resumes without another item start", () => {
    expect(
      project([
        start,
        retry,
        {
          ...base,
          type: "item/agentMessage/delta",
          itemId: "answer",
          delta: "Recovered",
        },
      ])?.phase,
    ).toBe("responding");
  });
  it("keeps compaction visible during a provider retry and resumes it afterward", () => {
    expect(project([start, compact, retry])).toMatchObject({
      phase: "retrying",
      attempt: 2,
      maxAttempts: 8,
      retryAt: 8000,
      compactionStartedAt: 1000,
    });
    expect(
      project([start, compact, retry, { ...base, type: "thread/compacted" }]),
    ).toMatchObject({
      phase: "waiting",
      compactionStartedAt: null,
      retryAt: null,
    });
  });

  it("clears retry status when a response actually starts", () => {
    expect(
      project([
        start,
        retry,
        {
          ...base,
          type: "item/started",
          item: { type: "agentMessage", id: "answer", text: "" },
        },
      ]),
    ).toMatchObject({ phase: "responding", attempt: null, detail: null });
  });

  it("clears stale state on a new turn or terminal failure", () => {
    expect(project([start, compact, retry, start])).toMatchObject({
      phase: "waiting",
      compactionStartedAt: null,
    });
    expect(
      project([
        start,
        retry,
        { ...base, type: "turn/completed", status: "failed" },
      ]),
    ).toBeUndefined();
  });

  it("supports retry events recorded before detailed retry metadata existed", () => {
    expect(
      project([
        start,
        {
          ...base,
          type: "provider/error",
          message: "Reconnecting",
          willRetry: true,
        },
      ]),
    ).toMatchObject({ phase: "retrying", attempt: null, retryAt: null });
  });

  it("distinguishes tools from waiting and reasoning", () => {
    const tool: ThreadEvent = {
      ...base,
      type: "item/started",
      item: {
        type: "commandExecution",
        id: "cmd",
        command: "sleep 5",
        cwd: "/tmp",
        status: "pending",
        approvalStatus: null,
      },
    };
    expect(project([start, tool])?.phase).toBe("working");
    expect(
      project([start, tool, { ...tool, type: "item/completed" }])?.phase,
    ).toBe("working");
    expect(
      project([
        start,
        {
          ...base,
          type: "item/started",
          item: { type: "reasoning", id: "thought", summary: [], content: [] },
        },
      ])?.phase,
    ).toBe("thinking");
  });
});
