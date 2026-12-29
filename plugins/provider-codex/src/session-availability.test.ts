import { describe, expect, it } from "vitest";
import { hasExternalOwner } from "./session-availability.js";
import { createFakePluginHost, startPlugin } from "@get-bb/plugin/testing";
import plugin from "../server.js";

const providerThreadId = "01a06ebf-1741-7293-aeae-5ce57d6527b6";

describe("session ownership", () => {
  it("distinguishes the daemon's provider children from another app or orphan", () => {
    const parents = new Map([
      [10, 1],
      [20, 10],
      [30, 20],
      [40, 1],
      [50, 40],
      [60, 1],
    ]);
    expect(hasExternalOwner([30], parents, 10)).toBe(false);
    expect(hasExternalOwner([50], parents, 10)).toBe(true);
    expect(hasExternalOwner([60], parents, 10)).toBe(true);
    expect(hasExternalOwner([30, 50], parents, 10)).toBe(true);
    expect(hasExternalOwner([], parents, 10)).toBe(false);
  });

  it("rechecks ownership on the owning host without resuming the session", async () => {
    let externallyOwned = true;
    const { bb, harness } = createFakePluginHost({
      pluginId: "provider-codex",
      experimental_declaredIconNames: ["ultrafast"],
      experimental_callHostRpc: () => ({ externallyOwned }),
    });
    try {
      await startPlugin(plugin, { bb });
      const check =
        harness.registrations.providerRegistrations[0]
          ?.experimental_getThreadInputAvailability;
      expect(check).toBeTypeOf("function");
      const context = {
        threadId: "thr_test",
        providerThreadId,
        hostId: "host_remote",
      };
      await expect(check?.(context)).resolves.toMatchObject({
        status: "locked",
      });
      externallyOwned = false;
      await expect(check?.(context)).resolves.toEqual({ status: "available" });
      expect(harness.inspection.experimental_hostRpcCalls).toMatchObject([
        {
          method: "svc.provider-codex.sessions.ownership",
          input: { providerThreadId },
          hostId: "host_remote",
        },
        {
          method: "svc.provider-codex.sessions.ownership",
          input: { providerThreadId },
          hostId: "host_remote",
        },
      ]);
    } finally {
      await harness.dispose();
    }
  });
});
