// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  clearTrackedPrivateBuildInstall,
  trackPrivateBuildInstall,
} from "../private-build/private-build-install-session";
import { ServerConnectionNotice } from "./ServerConnectionNotice";

const connection = vi.hoisted(() => ({
  state: "connected",
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/ws", () => ({
  wsManager: {
    getConnectionState: () => connection.state,
    onConnectionStateChange: (listener: () => void) => {
      connection.listeners.add(listener);
      return () => connection.listeners.delete(listener);
    },
  },
}));

function setConnection(state: string) {
  act(() => {
    connection.state = state;
    for (const listener of connection.listeners) listener();
  });
}

function wait(milliseconds: number) {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  connection.state = "connected";
});

afterEach(() => {
  cleanup();
  clearTrackedPrivateBuildInstall();
  vi.useRealTimers();
});

it("says that the server is gone after a few seconds, until it is back", () => {
  render(<ServerConnectionNotice />);
  setConnection("reconnecting");
  wait(3_000);
  expect(screen.queryByRole("status")).toBeNull();

  wait(4_000);
  expect(screen.getByRole("status").textContent).toBe(
    "The bb server is not answering. Reconnecting… 7s",
  );

  setConnection("connected");
  expect(screen.queryByRole("status")).toBeNull();
});

it("leaves an update to the update screen", () => {
  trackPrivateBuildInstall({ id: "install-1", version: null, startedAt: 1 });
  render(<ServerConnectionNotice />);
  setConnection("reconnecting");
  wait(10_000);
  expect(screen.queryByRole("status")).toBeNull();
});
