// @vitest-environment jsdom
import { cleanup, waitFor } from "@testing-library/react";
import { makeActionContext } from "@get-bb/plugin/testing";
import { renderSlot } from "@get-bb/plugin/testing/app";
import { useAppPanel } from "@get-bb/plugin/experimental-ui";
import type { ThreadAction, ThreadActionTarget } from "@get-bb/plugin/ui";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceStatus } from "../../contract.js";
import {
  makeWorkspaceStatus,
  makeWorkspaceWorkingTree,
} from "../../testing.js";
import { commit } from "../commit/commit-store.js";
import { pushThreadAction } from "./push-action.js";
import { push } from "./push-store.js";
import { gitApp, gitService } from "../test-thread-context.js";

const action = pushThreadAction({ push: vi.fn() });

const toast = vi.hoisted(() => ({
  loading: vi.fn((_title: string, _options?: unknown) => "toast-1"),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const AHEAD = makeWorkspaceStatus({
  checkout: { kind: "branch", branchName: "main", headSha: "abc" },
  branch: {
    currentBranch: "main",
    defaultBranch: "main",
    upstream: {
      ref: "origin/main",
      aheadCount: 2,
      behindCount: 0,
      gone: false,
    },
    remotes: ["origin"],
  },
});

const DIRTY_AHEAD = makeWorkspaceStatus({
  ...AHEAD,
  workingTree: makeWorkspaceWorkingTree({
    hasUncommittedChanges: true,
    state: "dirty_uncommitted",
  }),
});

const IN_SYNC = makeWorkspaceStatus({
  ...AHEAD,
  branch: {
    ...AHEAD.branch,
    upstream: {
      ref: "origin/main",
      aheadCount: 0,
      behindCount: 0,
      gone: false,
    },
  },
});

function target(
  overrides: Partial<ThreadActionTarget> = {},
): ThreadActionTarget {
  return {
    id: "thr-1",
    projectId: "proj-1",
    parentThreadId: null,
    parentNotifications: "auto",
    archivedAt: null,
    pinnedAt: null,
    sectionId: null,
    isUnread: false,
    isHidden: false,
    status: "idle",
    environment: {
      id: "env-1",
      path: "/work/env-1",
      status: "ready",
      hostLifecycle: "active",
    },
    ...overrides,
  };
}

type ItemFor = (thread: ThreadActionTarget) => ThreadAction | null;

function Probe({ onItem }: { onItem(item: ItemFor): void }) {
  const data = action.useData({
    threadIds: ["thr-1"],
    threads: [target()],
  });
  const panel = useAppPanel();
  useLayoutEffect(() => {
    onItem((thread) =>
      action.item({
        thread,
        data,
        ...makeActionContext({ panel }),
      }),
    );
  });
  return null;
}

function renderAction({
  workspace = AHEAD,
  settings = { showCommitButton: true },
}: {
  workspace?: WorkspaceStatus;
  settings?: Record<string, boolean>;
} = {}) {
  let itemFor: ItemFor | null = null;
  renderSlot(
    { component: Probe },
    {
      onItem: (next: ItemFor) => {
        itemFor = next;
      },
    },
    {
      services: [
        gitService({
          status: ({ keys }: { keys: string[] }) =>
            Object.fromEntries(
              keys.map((key) => [
                key,
                { outcome: "available" as const, workspace },
              ]),
            ),
        }),
      ],
      pluginId: "bb--git",
      appContext: gitApp,
      settings,
      sdk: {
        threads: { get: async () => ({ environmentId: "env-1" }) },
        subscribe: () => () => {},
      } as never,
    },
  );
  return (overrides: Partial<ThreadActionTarget> = {}) =>
    itemFor?.(target(overrides)) ?? null;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("push header action", () => {
  it("offers Push for a clean workspace with commits to push", async () => {
    const item = renderAction();
    await waitFor(() => expect(item()?.label).toBe("Push"));
    expect(action.placement).toBe("header");
    expect(item({ archivedAt: 1 })).toBeNull();
    expect(item({ environment: null })).toBeNull();
    expect(
      item({
        environment: {
          id: "env-2",
          path: "/x",
          status: "ready",
          hostLifecycle: "active",
        },
      }),
    ).toBeNull();
  });

  it.each([
    ["uncommitted changes leave the header to Commit", DIRTY_AHEAD, true],
    ["nothing is left to push", IN_SYNC, true],
    ["the Show Commit button setting is off", AHEAD, false],
  ])("hides Push when %s", async (_name, workspace, showCommitButton) => {
    const item = renderAction({ workspace, settings: { showCommitButton } });
    await settle();
    expect(item()).toBeNull();
  });
});

describe("push", () => {
  it("waits behind a running commit on the same thread and reports the push", async () => {
    let finishCommit: () => void = () => {};
    const environments = {
      commit: vi.fn(
        () =>
          new Promise((resolve) => {
            finishCommit = () =>
              resolve({ commitSha: "a".repeat(40), commitSubject: "One" });
          }),
      ),
      push: vi.fn(async () => ({
        ok: true,
        action: "push",
        message: "Pushed to origin/main",
        upstreamRef: "origin/main",
        pushedCommitCount: 2,
      })),
    };
    const committing = commit(environments as never, {
      threadId: "thr-1",
      environmentId: "env-1",
    });
    const pushing = push(environments as never, {
      threadId: "thr-1",
      environmentId: "env-1",
    });
    expect(toast.loading.mock.calls.map(([title]) => title)).toEqual([
      "Creating commit",
      "Push queued",
    ]);
    await vi.waitFor(() => expect(environments.commit).toHaveBeenCalled());
    expect(environments.push).not.toHaveBeenCalled();
    finishCommit();
    await Promise.all([committing, pushing]);
    expect(environments.push).toHaveBeenCalledWith("env-1");
    expect(toast.success).toHaveBeenLastCalledWith("Pushed to origin/main", {
      id: "toast-1",
      description: "2 commits",
    });
  });

  it("shows git's message when the remote rejects the push", async () => {
    const rejection = Object.assign(new Error("HTTP 409: rejected"), {
      status: 409,
      body: {
        code: "push_failed",
        message: "git push failed: ! [rejected] (fetch first)",
      },
    });
    await push(
      {
        push: vi.fn(async () => {
          throw rejection;
        }),
      } as never,
      { threadId: "thr-1", environmentId: "env-1" },
    );
    expect(toast.error).toHaveBeenCalledWith("Push failed", {
      id: "toast-1",
      description: "git push failed: ! [rejected] (fetch first)",
    });
  });
});
