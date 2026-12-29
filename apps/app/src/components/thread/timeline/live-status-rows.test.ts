import { expect, it } from "vitest";
import type { ThreadExecutionState } from "@bb/domain";
import type { TimelineSystemRow } from "@bb/server-contract";
import { rowsWithoutLiveStatusDuplicates } from "./live-status-rows.js";

const base = {
  threadId: "thr_test",
  turnId: "turn",
  sourceSeqStart: 1,
  sourceSeqEnd: 1,
  startedAt: 1000,
  createdAt: 1000,
};
const compaction: TimelineSystemRow = {
  ...base,
  id: "compaction",
  kind: "system",
  systemKind: "operation",
  operationKind: "compaction",
  title: "Compacting context",
  detail: null,
  status: "pending",
  completedAt: null,
};
const retry: TimelineSystemRow = {
  ...base,
  id: "retry",
  createdAt: 22000,
  startedAt: 22000,
  kind: "system",
  systemKind: "reconnect",
  title: "Reconnecting... 1/10",
  detail: "stream disconnected",
  status: null,
};
const state: ThreadExecutionState = {
  phase: "retrying",
  startedAt: 22000,
  compactionStartedAt: 1000,
  attempt: null,
  maxAttempts: null,
  retryAt: null,
  detail: "Reconnecting... 1/10\nstream disconnected",
};

it("moves the active compaction and its retry into one live indicator without discarding older errors", () => {
  const oldRetry = { ...retry, id: "old", startedAt: 0, createdAt: 0 };
  const error: TimelineSystemRow = {
    ...retry,
    id: "fatal",
    systemKind: "error",
    status: "error",
  };
  const rows = [oldRetry, compaction, retry, error];
  expect(rowsWithoutLiveStatusDuplicates(rows, state)).toEqual([
    oldRetry,
    error,
  ]);
  expect(rows).toHaveLength(4);
});

it("keeps completed compaction and retry history available after recovery", () => {
  const rows = [
    { ...compaction, status: "completed" as const, completedAt: 67000 },
    retry,
  ];
  expect(
    rowsWithoutLiveStatusDuplicates(rows, {
      ...state,
      phase: "responding",
      compactionStartedAt: null,
    }),
  ).toBe(rows);
  expect(rowsWithoutLiveStatusDuplicates(rows, undefined)).toBe(rows);
});

it("keeps a normal compaction visible once through the live indicator", () => {
  expect(
    rowsWithoutLiveStatusDuplicates([compaction], {
      ...state,
      phase: "compacting",
      startedAt: 1000,
    }),
  ).toEqual([]);
});
