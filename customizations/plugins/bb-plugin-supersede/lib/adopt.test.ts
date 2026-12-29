import assert from "node:assert/strict";
import { decideAdopt } from "./adopt.ts";
import { PENDING_TTL_MS, type PendingAttach } from "./pending.ts";

const pending: PendingAttach = {
  threadId: "thr_child",
  title: "Old work",
  projectId: "proj_a",
  attachedAt: 1_000,
};

{
  const got = decideAdopt(null, { id: "thr_new" }, 2_000);
  assert.deepEqual(got, { action: "skip", reason: "no-pending" });
}

{
  const got = decideAdopt(pending, { id: "thr_new", projectId: "proj_a" }, 2_000);
  assert.deepEqual(got, {
    action: "adopt",
    childThreadId: "thr_child",
    title: "Old work",
  });
}

{
  const got = decideAdopt(pending, { id: "thr_child" }, 2_000);
  assert.deepEqual(got, { action: "skip", reason: "same-thread" });
}

{
  const got = decideAdopt(
    pending,
    { id: "thr_new", parentThreadId: "thr_other" },
    2_000,
  );
  assert.deepEqual(got, { action: "skip", reason: "already-child" });
}

{
  const got = decideAdopt(
    pending,
    { id: "thr_new", projectId: "proj_b" },
    2_000,
  );
  assert.deepEqual(got, { action: "skip", reason: "project-mismatch" });
}

{
  const got = decideAdopt(pending, { id: "thr_new" }, 1_000 + PENDING_TTL_MS + 1);
  assert.deepEqual(got, { action: "skip", reason: "stale" });
}
