import { describe, expect, it } from "vitest";
import type { WorkspaceStatus } from "./contract.js";
import { resolveWorkspacePushTarget } from "./push-target.js";
import { makeWorkspaceMergeBase, makeWorkspaceStatus } from "./testing.js";

type StatusInput = {
  checkout?: WorkspaceStatus["checkout"];
  currentBranch?: string;
  upstream?: WorkspaceStatus["branch"]["upstream"];
  remotes?: string[];
  mergeBaseAheadCount?: number | null;
};

function status({
  checkout = { kind: "branch", branchName: "feature", headSha: null },
  currentBranch = "feature",
  upstream = null,
  remotes = ["origin"],
  mergeBaseAheadCount = null,
}: StatusInput): WorkspaceStatus {
  return makeWorkspaceStatus({
    checkout,
    branch: { currentBranch, defaultBranch: "main", upstream, remotes },
    mergeBase:
      mergeBaseAheadCount === null
        ? null
        : makeWorkspaceMergeBase({
            aheadCount: mergeBaseAheadCount,
            hasCommittedUnmergedChanges: mergeBaseAheadCount > 0,
          }),
  });
}

const tracking = (aheadCount: number, gone = false) => ({
  ref: "origin/feature",
  aheadCount,
  behindCount: 0,
  gone,
});

describe("resolveWorkspacePushTarget", () => {
  it.each([
    [
      "pushes commits ahead of the upstream",
      status({ upstream: tracking(2) }),
      { kind: "upstream", aheadCount: 2 },
    ],
    [
      "pushes the default branch when it is ahead of its upstream",
      status({ currentBranch: "main", upstream: tracking(1) }),
      { kind: "upstream", aheadCount: 1 },
    ],
    [
      "skips an upstream that is in sync",
      status({ upstream: tracking(0) }),
      null,
    ],
    [
      "does not recreate a deleted upstream branch",
      status({ upstream: tracking(3, true), mergeBaseAheadCount: 3 }),
      null,
    ],
    [
      "publishes an unpublished branch to origin",
      status({ remotes: ["fork", "origin"], mergeBaseAheadCount: 2 }),
      { kind: "publish", remote: "origin", aheadCount: 2 },
    ],
    [
      "publishes to the only remote when it is not origin",
      status({ remotes: ["fork"], mergeBaseAheadCount: 1 }),
      { kind: "publish", remote: "fork", aheadCount: 1 },
    ],
    [
      "skips publishing when several remotes leave the target ambiguous",
      status({ remotes: ["fork", "upstream"], mergeBaseAheadCount: 1 }),
      null,
    ],
    [
      "skips publishing a branch with no new commits",
      status({ mergeBaseAheadCount: 0 }),
      null,
    ],
    [
      "skips publishing the default branch",
      status({ currentBranch: "main", mergeBaseAheadCount: 1 }),
      null,
    ],
    [
      "skips a detached checkout",
      status({
        checkout: { kind: "detached", headSha: "abc" },
        upstream: tracking(1),
      }),
      null,
    ],
  ])("%s", (_name, input, expected) => {
    expect(resolveWorkspacePushTarget(input)).toEqual(expected);
  });
});
