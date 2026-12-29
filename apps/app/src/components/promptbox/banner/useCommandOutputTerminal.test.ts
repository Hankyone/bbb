import { describe, expect, it } from "vitest";
import { followOutputFileCommand } from "./useCommandOutputTerminal";

describe("followOutputFileCommand", () => {
  it("follows the file with PowerShell on Windows hosts, quoting the path", () => {
    expect(
      followOutputFileCommand(
        "win32",
        "C:\Users\O'Neil\AppData\Local\Temp\claude\tasks\b1.output",
      ),
    ).toBe(
      "Get-Content -LiteralPath 'C:\Users\O''Neil\AppData\Local\Temp\claude\tasks\b1.output' -Wait",
    );
  });

  it("follows the file with tail elsewhere, quoting the path", () => {
    expect(
      followOutputFileCommand("darwin", "/tmp/claude/it's here/b1.output"),
    ).toBe(`tail -n +1 -F '/tmp/claude/it'"'"'s here/b1.output'`);
  });
});
