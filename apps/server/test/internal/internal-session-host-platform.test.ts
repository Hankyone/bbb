import {
  HOST_DAEMON_PROTOCOL_VERSION,
  type HostPlatform,
} from "@bb/host-daemon-contract";
import { hostSchema } from "@bb/domain";
import { describe, expect, it } from "vitest";
import {
  createTestDaemonHostKey,
  startTestServer,
} from "../helpers/test-app.js";

describe("internal session host platform", () => {
  it("stores the platform each session reports on the public host", async () => {
    const server = await startTestServer();
    try {
      const hostId = "host-platform";
      const hostKey = createTestDaemonHostKey({ hostId });
      const openSession = async (
        instanceId: string,
        platform: HostPlatform,
      ) => {
        const response = await fetch(
          `${server.baseUrl}/internal/session/open`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${hostKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              hostId,
              instanceId,
              hostName: "Platform Host",
              hasMachineCredential: false,
              platform,
              dataDir: `/tmp/${hostId}`,
              localApiPort: 38_888,
              protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
              activeThreads: [],
              openThreadWork: [],
              undeliveredEventThreadIds: [],
              loadedEnvironments: [],
            }),
          },
        );
        expect(response.status).toBe(201);
      };
      const readPlatform = async () => {
        const response = await fetch(
          `${server.baseUrl}/api/v1/hosts/${hostId}`,
        );
        return hostSchema.parse(await response.json()).platform;
      };

      await openSession("instance-1", "win32");
      expect(await readPlatform()).toBe("win32");

      await openSession("instance-2", "wsl");
      expect(await readPlatform()).toBe("wsl");
    } finally {
      await server.close();
    }
  });
});
