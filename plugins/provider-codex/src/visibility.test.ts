import { describe, expect, it } from "vitest";
import { codexVisibilityMetadata } from "./visibility.js";

describe("codex visibility raw events", () => {
  it("classifies supported warnings and terminal acknowledgements", () => {
    expect(
      codexVisibilityMetadata.describeRawEvent({
        jsonrpc: "2.0",
        method: "warning",
        params: { threadId: null, message: "A warning" },
      }),
    ).toEqual({ kind: "warning", coverage: "normalized" });
    expect(
      codexVisibilityMetadata.describeRawEvent({
        jsonrpc: "2.0",
        method: "guardianWarning",
        params: { threadId: "thread-1", message: "A guardian warning" },
      }),
    ).toEqual({ kind: "guardianWarning", coverage: "normalized" });
    expect(
      codexVisibilityMetadata.describeRawEvent({
        jsonrpc: "2.0",
        method: "item/commandExecution/terminalInteraction",
        params: {
          threadId: "thread-1",
          turnId: "turn-1",
          itemId: "item-1",
          processId: "process-1",
          stdin: "\u0003",
        },
      }),
    ).toEqual({
      kind: "item/commandExecution/terminalInteraction",
      coverage: "noise",
    });
  });
});
