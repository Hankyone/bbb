import assert from "node:assert/strict";
import { unarchivedDescendantIds } from "./archiveSubtree.ts";

{
  const got = unarchivedDescendantIds(
    [
      { id: "parent", parentThreadId: null, archivedAt: 1 },
      { id: "child", parentThreadId: "parent", archivedAt: null },
      { id: "other", parentThreadId: null, archivedAt: null },
    ],
    "parent",
  );
  assert.deepEqual(got, ["child"]);
}

{
  const got = unarchivedDescendantIds(
    [
      { id: "parent", parentThreadId: null, archivedAt: 1 },
      { id: "child", parentThreadId: "parent", archivedAt: null },
      { id: "grand", parentThreadId: "child", archivedAt: null },
    ],
    "parent",
  );
  assert.equal(got.length, 2);
  assert.ok(got.includes("child"));
  assert.ok(got.includes("grand"));
}

{
  const got = unarchivedDescendantIds(
    [
      { id: "parent", parentThreadId: null, archivedAt: 1 },
      { id: "child", parentThreadId: "parent", archivedAt: 2 },
      { id: "grand", parentThreadId: "child", archivedAt: null },
    ],
    "parent",
  );
  assert.deepEqual(got, ["grand"]);
}

{
  const got = unarchivedDescendantIds(
    [{ id: "parent", parentThreadId: null, archivedAt: 1 }],
    "parent",
  );
  assert.deepEqual(got, []);
}
