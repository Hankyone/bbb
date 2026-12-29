// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  act,
  fireEvent,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ThreadExecutionState } from "@bb/domain";
import { TimelineWorkingIndicator } from "./TimelineWorkingIndicator.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows one compaction retry label and keeps the actual connection error in its details", () => {
  vi.useFakeTimers();
  vi.setSystemTime(46000);
  const detail = "Reconnecting... 1/10\nstream disconnected before completion";
  render(
    <TimelineWorkingIndicator
      execution={{
        phase: "retrying",
        startedAt: 22000,
        compactionStartedAt: 1000,
        detail,
        attempt: null,
        maxAttempts: null,
        retryAt: null,
      }}
      details={detail}
    />,
  );
  const label = screen.getByText(
    "Compacting conversation · retrying connection · attempt 1/10 · 45s",
  );
  fireEvent.click(label);
  expect(screen.queryByText(/Reconnecting/)).toBeNull();
  expect(
    screen.getByText("stream disconnected before completion"),
  ).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText(/attempt 1\/10 · 46s/)).toBeTruthy();
});

it("replaces generic thinking with the live retry countdown and compaction status", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const execution: ThreadExecutionState = {
    phase: "retrying",
    startedAt: 1000,
    detail: null,
    attempt: 2,
    maxAttempts: 8,
    retryAt: 4000,
    compactionStartedAt: null,
  };
  const view = render(<TimelineWorkingIndicator execution={execution} />);
  expect(screen.getByText(/next attempt in 3s/)).toBeTruthy();
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.queryByText(/next attempt in/)).toBeNull();
  view.rerender(
    <TimelineWorkingIndicator
      execution={{ ...execution, phase: "compacting" }}
    />,
  );
  expect(
    screen.getByText(/Compacting conversation · resumes automatically/),
  ).toBeTruthy();
  expect(screen.queryByText(/Retrying automatically/)).toBeNull();
  view.rerender(
    <TimelineWorkingIndicator
      execution={{ ...execution, phase: "responding" }}
    />,
  );
  expect(screen.getByText("Responding…")).toBeTruthy();
});
