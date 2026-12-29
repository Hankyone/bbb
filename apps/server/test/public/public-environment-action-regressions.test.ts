import { describe, expect, it } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";
import { installGitPluginWithHost } from "../helpers/git-plugin.js";
import {
  makeWorkspaceMergeBase,
  makeWorkspaceStatus,
} from "bb-plugin-bb--git/testing";

const unpublishedBranchStatus = makeWorkspaceStatus({
  workingTree: {
    hasUncommittedChanges: false,
    state: "committed_unmerged",
    insertions: 0,
    deletions: 0,
    lineStatsComplete: true,
    fileCount: 0,
    files: [],
  },
  checkout: { kind: "branch", branchName: "bb/feature", headSha: null },
  branch: {
    currentBranch: "bb/feature",
    defaultBranch: "main",
    upstream: null,
    remotes: ["origin"],
  },
  mergeBase: makeWorkspaceMergeBase({
    mergeBaseBranch: "release",
    aheadCount: 2,
    hasCommittedUnmergedChanges: true,
  }),
});

describe("public environment action regressions", () => {
  it("rejects the removed squash-merge action with a 400", async () => {
    await withTestHarness(async (harness) => {
      const squashMergeResponse = await harness.app.request(
        "/api/v1/environments/env_missing/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "squash_merge",
            options: { mergeBaseBranch: "main" },
          }),
        },
      );
      expect(squashMergeResponse.status).toBe(400);
      await expect(readJson(squashMergeResponse)).resolves.toMatchObject({
        code: "invalid_request",
      });
    });
  });

  it("rejects legacy environment action payloads that still send threadId", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-target",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        environmentProviderId: "git-worktree",
        path: "/tmp/thread-target",
      });

      const mismatchedResponse = await harness.app.request(
        `/api/v1/environments/${environment.id}/actions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "commit",
            threadId: "thread-legacy",
          }),
        },
      );
      expect(mismatchedResponse.status).toBe(400);
      await expect(readJson(mismatchedResponse)).resolves.toMatchObject({
        code: "invalid_request",
      });
    });
  });

  it("publishes an unpublished branch against the environment merge base and maps push rejections to 409", async () => {
    const server = await startTestServer();
    try {
      const { host, session } = seedHostSession(server.deps, {
        id: "host-push",
      });
      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        mergeBaseBranch: "release",
        path: "/tmp/push-env",
      });
      const pushes: (string | null)[] = [];
      let rejectPush = false;
      const responder = await installGitPluginWithHost(server, {
        hostId: host.id,
        sessionId: session.id,
        reads: {
          status: unpublishedBranchStatus,
          diff: {
            diff: "",
            files: "",
            mergeBaseRef: null,
            shortstat: "",
            truncated: false,
          },
        },
        handleOther({ command }) {
          if (
            command.type !== "workspace.push" ||
            command.environmentId !== environment.id
          ) {
            throw new Error(`unexpected host command ${command.type}`);
          }
          pushes.push(command.setUpstreamRemote);
          return rejectPush
            ? {
                ok: false,
                errorCode: "git_push_failed",
                errorMessage: "git push failed: ! [rejected] (fetch first)",
              }
            : { ok: true, result: { upstreamRef: "origin/bb/feature" } };
        },
      });
      const requestPush = () =>
        server.app.request(`/api/v1/environments/${environment.id}/actions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "push" }),
        });

      const published = await requestPush();
      expect(published.status).toBe(200);
      await expect(readJson(published)).resolves.toMatchObject({
        action: "push",
        upstreamRef: "origin/bb/feature",
        pushedCommitCount: 2,
      });
      const statusCall = responder.requests.find(
        ({ command }) =>
          command.type === "plugin.host.call" &&
          command.method.endsWith(".status"),
      );
      expect(
        statusCall?.command.type === "plugin.host.call"
          ? statusCall.command.input
          : null,
      ).toMatchObject({ mergeBaseBranch: "release" });

      rejectPush = true;
      const rejected = await requestPush();
      expect(rejected.status).toBe(409);
      await expect(readJson(rejected)).resolves.toMatchObject({
        code: "push_failed",
        message: expect.stringContaining("[rejected]"),
      });
      expect(pushes).toEqual(["origin", "origin"]);
      responder.unregister();
    } finally {
      await server.close();
    }
  });
});
