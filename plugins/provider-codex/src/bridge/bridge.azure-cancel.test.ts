import { afterEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { withAzureCredential } from "../azure-astra.js";
import { experimental_killAllChildrenForTests, handleLine } from "./bridge.js";

vi.mock("../azure-astra.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../azure-astra.js")>();
  return { ...original, withAzureCredential: vi.fn() };
});

afterEach(() => {
  experimental_killAllChildrenForTests();
  vi.resetAllMocks();
});

it("does not launch a stopped session when credential lookup completes later", async () => {
  let resolveCredential!: (env: NodeJS.ProcessEnv) => void;
  const credential = new Promise<NodeJS.ProcessEnv>((resolve) => {
    resolveCredential = resolve;
  });
  vi.mocked(withAzureCredential).mockReturnValue(credential);
  const harness = createBridgeJsonRpcTestHarness(handleLine);
  try {
    harness.sendRequest(1, "thread/start", {
      threadId: "thr_azurecancel",
      cwd: "/tmp",
      instructionMode: "append",
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        model: "azure/gpt-6-astra",
      },
    });
    harness.sendRequest(2, "thread/stop", {
      threadId: "thr_azurecancel",
      providerThreadId: "pending",
      intent: "release",
      activeTurnId: null,
    });
    expect((await harness.waitForResponse(2)).error).toBeUndefined();
    resolveCredential({});
    expect((await harness.waitForResponse(1)).error?.message).toContain(
      "stopped before credential lookup completed",
    );
    expect(
      harness.messages.some((message) =>
        JSON.stringify(message).includes('"kind":"thread.started"'),
      ),
    ).toBe(false);
  } finally {
    resolveCredential({});
    harness.restore();
  }
});
