// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { wsManager } from "@/lib/ws";
import { useThreadInputFocus } from "./useThreadInputFocus";

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("tracks the focused thread across pane changes, app blur, visibility, and unmount", () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("visible");
  const { rerender, unmount } = renderHook(
    ({ threadId, isFocused }) => useThreadInputFocus(threadId, isFocused),
    { initialProps: { threadId: "thr_one", isFocused: true } },
  );
  expect(wsManager.subscribe).toHaveBeenLastCalledWith({
    kind: "thread-input",
    threadId: "thr_one",
  });
  rerender({ threadId: "thr_one", isFocused: false });
  expect(wsManager.unsubscribe).toHaveBeenLastCalledWith({
    kind: "thread-input",
    threadId: "thr_one",
  });
  rerender({ threadId: "thr_two", isFocused: true });
  expect(wsManager.subscribe).toHaveBeenLastCalledWith({
    kind: "thread-input",
    threadId: "thr_two",
  });
  focused.mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("blur")));
  expect(wsManager.unsubscribe).toHaveBeenLastCalledWith({
    kind: "thread-input",
    threadId: "thr_two",
  });
  const subscribeCount = vi.mocked(wsManager.subscribe).mock.calls.length;
  act(() => window.dispatchEvent(new Event("focus")));
  expect(wsManager.subscribe).toHaveBeenCalledTimes(subscribeCount);
  focused.mockReturnValue(true);
  act(() => window.dispatchEvent(new Event("focus")));
  visibility.mockReturnValue("hidden");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(wsManager.unsubscribe).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue("visible");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  unmount();
  expect(wsManager.unsubscribe).toHaveBeenCalledTimes(4);
});
