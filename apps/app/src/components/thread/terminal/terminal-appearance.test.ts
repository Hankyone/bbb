// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { readTerminalAppearance } from "./terminal-appearance";

const root = document.documentElement;
const resolveStyle = window.getComputedStyle.bind(window);

afterEach(() => {
  vi.restoreAllMocks();
  root.removeAttribute("style");
});

it("paints the terminal with the sidebar surface and text colors", () => {
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
    element === root ? resolveStyle(root) : (element as HTMLElement).style,
  );
  root.style.setProperty("--sidebar", "rgb(1, 2, 3)");
  root.style.setProperty("--sidebar-foreground", "rgb(4, 5, 6)");
  root.style.setProperty("--foreground", "rgb(7, 8, 9)");
  root.style.setProperty("--font-terminal", '"My Font", monospace');

  expect(readTerminalAppearance()).toMatchObject({
    colors: {
      background: "rgb(1, 2, 3)",
      cursorAccent: "rgb(1, 2, 3)",
      foreground: "rgb(4, 5, 6)",
      cursor: "rgb(4, 5, 6)",
    },
    fontFamily: '"My Font", monospace',
  });
});
