import { getThread } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { describe, expect, it } from "vitest";
import type { ThreadInputAvailability } from "@bb/domain";
import { sendThreadMessage } from "../../src/services/threads/thread-send.js";
import { getThreadInputAvailability } from "../../src/services/threads/thread-input-availability.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("thread input availability", () => {
  it("reports a lock, rejects before recording a prompt, and observes release", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, { id: "host-ownership" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/ownership",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/ownership",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        threadId: thread.id,
        providerThreadId: "saved-session",
      });
      const registration = harness.deps.providerRegistry.get(thread.providerId);
      if (!registration) throw new Error("Missing provider");
      let availability: ThreadInputAvailability = {
        status: "locked",
        message: "Session open in another app",
      };
      registration.getThreadInputAvailability = async (context) => {
        expect(context).toEqual({
          threadId: thread.id,
          providerThreadId: "saved-session",
          hostId: host.id,
        });
        return availability;
      };
      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/input-availability`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(availability);
      const before = listEvents(harness.db, { threadId: thread.id });
      await expect(
        sendThreadMessage(harness.deps, {
          background: false,
          originPluginId: null,
          senderUserId: null,
          environment,
          thread,
          trigger: "user",
          payload: {
            input: [{ type: "text", text: "keep my draft", mentions: [] }],
            mode: "start",
          },
        }),
      ).rejects.toThrow("Session open in another app");
      expect(listEvents(harness.db, { threadId: thread.id })).toEqual(before);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      availability = { status: "available" };
      await expect(
        getThreadInputAvailability(harness.deps, thread),
      ).resolves.toEqual(availability);
      registration.getThreadInputAvailability = async () => {
        throw new Error("host disconnected");
      };
      await expect(
        getThreadInputAvailability(harness.deps, thread),
      ).resolves.toMatchObject({ status: "unavailable" });
    });
  });
});
