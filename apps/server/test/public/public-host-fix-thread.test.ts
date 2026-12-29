import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getThread, updateHost } from "@bb/db";
import { threadSchema } from "@bb/domain";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@bb/host-daemon-contract";
import { describe, expect, it } from "vitest";
import { getThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import { readJson } from "../helpers/json.js";
import {
  seedHost,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const API = "/api/v1";

function startFixThread(harness: TestAppHarness, hostId: string) {
  return harness.app.request(`${API}/hosts/${hostId}/fix-thread`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ origin: "cli" }),
  });
}

describe("host fix threads", () => {
  it("starts a thread in the update project that carries the machine's reported problem", async () => {
    await withTestHarness(async (harness) => {
      const { host: primary } = seedHostSession(harness.deps, {
        id: "host_primary",
      });
      seedPrimaryHost(harness.deps, primary.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: primary.id,
        path: "/tmp/bb-custom",
      });
      await writeFile(
        join(harness.config.dataDir, "private-build-source.json"),
        JSON.stringify({ projectId: project.id, repoRoot: "/tmp/bb-custom" }),
      );
      const broken = seedHost(harness.deps, {
        id: "host_broken",
        name: "Ubuntu-WSL",
      });
      const failure =
        "The new bb host package could not start: Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'node-datachannel'";
      updateHost(harness.db, harness.hub, broken.id, {
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
        lastUpdateFailure: failure,
      });

      const response = await startFixThread(harness, broken.id);

      expect(response.status).toBe(201);
      const thread = threadSchema.parse(await readJson(response));
      expect(thread.projectId).toBe(project.id);
      expect(getThread(harness.db, thread.id)?.title).toBe("Fix Ubuntu-WSL");
      const input = getThreadProvisionContext(harness.db, thread.id)?.request
        .input;
      const prompt = input?.[0]?.type === "text" ? input[0].text : "";
      expect(prompt).toContain('The bb machine "Ubuntu-WSL" (id host_broken');
      expect(prompt).toContain(failure);
      expect(prompt).toContain(
        "Ask me before restarting the bb server, installing a build",
      );
    });
  });

  it("refuses a machine with nothing to fix and machine credentials", async () => {
    await withTestHarness(async (harness) => {
      const healthy = seedHost(harness.deps, { id: "host_healthy" });

      const response = await startFixThread(harness, healthy.id);
      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "host_has_no_problem",
      });

      const forbidden = await harness.app.request(
        `${API}/hosts/${healthy.id}/fix-thread`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
          body: JSON.stringify({ origin: "cli" }),
        },
      );
      expect(forbidden.status).toBe(403);
    });
  });
});
