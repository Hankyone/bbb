import { describe, expect, it } from "vitest";
import { subjectFromStat } from "./commitMessage";

describe("subjectFromStat", () => {
  it("names the changed files", () => {
    expect(
      subjectFromStat(
        " src/app.tsx | 4 ++--\n docs/guide.md | 1 +\n 2 files changed, 3 insertions(+), 2 deletions(-)",
      ),
    ).toBe("Update app.tsx, guide.md");
  });

  it("stays short when many or long names changed", () => {
    const stat = (names: string[]) =>
      names.map((name) => ` ${name} | 1 +`).join("\n");
    expect(subjectFromStat(stat(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]))).toBe(
      "Update a.ts, b.ts, c.ts and 2 more",
    );
    expect(subjectFromStat(stat([`${"x".repeat(90)}.ts`]))).toBe(
      "Update 1 file",
    );
    expect(subjectFromStat(null)).toBe("Update project files");
  });
});
