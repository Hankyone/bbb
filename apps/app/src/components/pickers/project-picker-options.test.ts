import { describe, expect, it } from "vitest";
import { projectPickerOptions } from "./project-picker-options";

const projects = [
  { id: "proj_a", name: "Alpha", hidden: false },
  { id: "proj_b", name: "Beta", hidden: true },
  { id: "proj_c", name: "Gamma", hidden: false },
];

describe("projectPickerOptions", () => {
  it("leaves hidden projects out of the picker", () => {
    expect(projectPickerOptions(projects, "proj_a")).toEqual([
      { id: "proj_a", name: "Alpha" },
      { id: "proj_c", name: "Gamma" },
    ]);
  });

  it("keeps a hidden project listed while it is the selected one", () => {
    expect(
      projectPickerOptions(projects, "proj_b").map((project) => project.id),
    ).toEqual(["proj_a", "proj_b", "proj_c"]);
  });
});
