// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetPromptHistoryRequestedForTests,
  usePromptHistoryEnabled,
} from "./usePromptHistoryEnabled";

function pressIn(text: string, init: KeyboardEventInit) {
  const editor = document.createElement("div");
  editor.setAttribute("contenteditable", "true");
  editor.append(document.createElement("p"));
  editor.firstElementChild!.textContent = text;
  document.body.append(editor);
  act(() => {
    editor.firstElementChild!.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, ...init }),
    );
  });
  editor.remove();
}

afterEach(() => {
  cleanup();
  resetPromptHistoryRequestedForTests();
});

describe("usePromptHistoryEnabled", () => {
  it("waits for ArrowUp in an empty editor", () => {
    const { result } = renderHook(() => usePromptHistoryEnabled());

    pressIn("", { key: "a" });
    pressIn("draft", { key: "ArrowUp" });
    pressIn("", { key: "ArrowUp", isComposing: true });
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }),
      );
    });
    expect(result.current).toBe(false);

    pressIn("", { key: "ArrowUp" });
    expect(result.current).toBe(true);
  });

  it("remembers the request for later mounts", () => {
    const first = renderHook(() => usePromptHistoryEnabled());
    pressIn("", { key: "ArrowUp" });
    expect(first.result.current).toBe(true);
    first.unmount();

    const second = renderHook(() => usePromptHistoryEnabled());
    expect(second.result.current).toBe(true);
  });
});
