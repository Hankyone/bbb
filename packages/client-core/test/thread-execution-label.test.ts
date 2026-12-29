import { expect, it } from "vitest";
import type { ThreadExecutionState } from "@bb/domain";
import { getThreadExecutionLabel } from "../src/thread/thread-execution-label.js";

const retry: ThreadExecutionState = {
  phase: "retrying",
  startedAt: 1000,
  detail: "timeout",
  attempt: 2,
  maxAttempts: 8,
  retryAt: 7000,
  compactionStartedAt: null,
};

it("counts down a retry without claiming the request has succeeded", () => {
  expect(getThreadExecutionLabel(retry, 4000)).toBe(
    "Retrying automatically · attempt 2/8 · next attempt in 3s",
  );
  expect(getThreadExecutionLabel(retry, 9000)).toBe(
    "Retrying automatically · attempt 2/8",
  );
});

it("describes automatic compaction with elapsed time", () => {
  expect(
    getThreadExecutionLabel({ ...retry, phase: "compacting" }, 61000),
  ).toBe("Compacting conversation · resumes automatically · 60s");
});

it("describes a real connection retry within compaction as one operation", () => {
  expect(
    getThreadExecutionLabel(
      {
        ...retry,
        startedAt: 22000,
        compactionStartedAt: 1000,
        attempt: null,
        maxAttempts: null,
        retryAt: null,
        detail: "Reconnecting... 1/10\nstream disconnected before completion",
      },
      46000,
    ),
  ).toBe("Compacting conversation · retrying connection · attempt 1/10 · 45s");
});
