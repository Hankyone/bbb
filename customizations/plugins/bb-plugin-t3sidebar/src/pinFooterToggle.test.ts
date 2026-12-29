// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { FOOTER_TOGGLE_TESTID, pinFooterToggle } from "./pinFooterToggle";

afterEach(() => {
  document.body.replaceChildren();
});

function footerRow() {
  const row = document.createElement("ul");
  const settings = document.createElement("li");
  settings.textContent = "Settings";
  const toggle = document.createElement("li");
  const button = document.createElement("button");
  button.dataset.testid = FOOTER_TOGGLE_TESTID;
  button.textContent = "Switch sidebar view";
  toggle.append(button);
  const bug = document.createElement("li");
  bug.textContent = "Bug";
  const spacer = document.createElement("li");
  spacer.setAttribute("aria-hidden", "true");
  row.append(settings, toggle, bug, spacer);
  document.body.append(row);
  return { row, toggle };
}

describe("pinFooterToggle", () => {
  it("moves the toggle to the far right of the footer row", () => {
    const { row, toggle } = footerRow();
    expect(pinFooterToggle(row)).toBe(true);
    expect(row.lastElementChild).toBe(toggle);
    expect([...row.children].map((node) => node.textContent)).toEqual([
      "Settings",
      "Bug",
      "",
      "Switch sidebar view",
    ]);
  });

  it("is a no-op when the toggle is already last", () => {
    const { row, toggle } = footerRow();
    pinFooterToggle(row);
    const before = [...row.children];
    expect(pinFooterToggle(row)).toBe(true);
    expect([...row.children]).toEqual(before);
    expect(row.lastElementChild).toBe(toggle);
  });
});
