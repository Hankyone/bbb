// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { StatusOrTime } from "./StatusSlot";

afterEach(cleanup);

const thread: PluginSidebarThread = {
  id: "thread",
  projectId: "project",
  title: "Test",
  titleFallback: null,
  displayTitle: "Test",
  parentThreadId: null,
  parentNotifications: "auto",
  lifecycleOwnerThreadId: null,
  sourceThreadId: null,
  sectionId: null,
  originKind: null,
  originPluginId: null,
  providerId: "pi",
  status: "active",
  runtimeStatus: "active",
  queuedWork: "none",
  hasPendingInteraction: false,
  activity: {
    workflows: 0,
    backgroundAgents: 0,
    backgroundCommands: 0,
    planMode: 0,
  },
  indicator: "runtime",
  indicatorLabel: "Retrying automatically · attempt 2/8",
  isUnread: false,
  isPinned: false,
  pinnedAt: null,
  pinSortKey: null,
  isArchived: false,
  archivedAt: null,
  href: "/projects/project/threads/thread",
  isHidden: false,
  environment: null,
  host: null,
  experimental_workEnvironmentIds: [],
  createdAt: 1,
  updatedAt: 1,
  lastReadAt: 1,
  latestAttentionAt: 1,
  experimental_statusChangedAt: 1,
};

it("keeps the completion age when a finished reply is read and resets it after the next completion", () => {
  const now = 10_000_000;
  const finishedThread: PluginSidebarThread = {
    ...thread,
    status: "idle",
    runtimeStatus: "idle",
    indicator: "unread-success",
    indicatorLabel: "Unread thread succeeded",
    isUnread: true,
    latestAttentionAt: now - 2 * 3_600_000,
    updatedAt: now - 2 * 3_600_000,
  };
  const view = render(<StatusOrTime thread={finishedThread} now={now} />);
  expect(screen.getByLabelText("Unread thread succeeded")).toBeTruthy();

  const readThread: PluginSidebarThread = {
    ...finishedThread,
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    lastReadAt: now,
    updatedAt: now,
  };
  view.rerender(<StatusOrTime thread={readThread} now={now} />);
  expect(screen.queryByLabelText("Unread thread succeeded")).toBeNull();
  expect(screen.getByText("2h")).toBeTruthy();

  view.rerender(
    <StatusOrTime
      thread={{ ...readThread, latestAttentionAt: now }}
      now={now}
    />,
  );
  expect(screen.getByText("now")).toBeTruthy();
});
