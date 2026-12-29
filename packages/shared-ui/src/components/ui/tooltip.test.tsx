// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./tooltip";

afterEach(cleanup);

function renderTooltip() {
  render(
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger>Project</TooltipTrigger>
        <TooltipContent>Project details</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
  return screen.getByRole("button", { name: "Project" });
}

describe("TooltipTrigger focus", () => {
  it("opens when keyboard navigation focuses the trigger", () => {
    const trigger = renderTooltip();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => trigger.focus());
    expect(screen.queryByRole("tooltip")).not.toBeNull();
  });

  it("stays closed when the browser restores focus after the window returns", () => {
    const trigger = renderTooltip();
    fireEvent.keyDown(document.body, { key: "Alt" });
    fireEvent.blur(window);
    act(() => trigger.focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
