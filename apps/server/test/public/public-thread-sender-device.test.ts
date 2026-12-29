import { threadQueuedMessageSchema } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { senderDeviceFromUserAgent } from "../../src/services/threads/sender-device.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const IPHONE_WEBVIEW =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const MAC_DESKTOP_APP =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) bb/1.0.0 Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36";

describe("sender device tag", () => {
  it.each([
    [IPHONE_WEBVIEW, "iPhone"],
    [MAC_DESKTOP_APP, "Mac"],
    [
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
      "Android phone",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
      "Windows PC",
    ],
    ["node", null],
    [undefined, null],
  ])("reads %s as %s", (userAgent, device) => {
    expect(senderDeviceFromUserAgent(userAgent)).toBe(device);
  });

  it("tells the agent which device a user message came from, once, and never for agent messages", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, { id: "host-device" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/sender-device",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const sender = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const text = { type: "text", text: "check my open tab", mentions: [] };
      const queue = async (userAgent: string, senderThreadId?: string) => {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/queued-messages`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "user-agent": userAgent,
            },
            body: JSON.stringify({
              input: [text],
              model: "gpt-5",
              reasoningLevel: "medium",
              permissionMode: "full",
              serviceTier: "default",
              ...(senderThreadId ? { senderThreadId } : {}),
            }),
          },
        );
        expect(response.status).toBe(201);
        return threadQueuedMessageSchema.parse(await readJson(response));
      };
      const deviceNote = (device: string) => ({
        type: "text",
        text: `The user sent this message from their ${device}.`,
        mentions: [],
        visibility: "agent-only",
      });

      const fromPhone = await queue(IPHONE_WEBVIEW);
      expect(fromPhone.content).toEqual([text, deviceNote("iPhone")]);

      const fromAgent = await queue(MAC_DESKTOP_APP, sender.id);
      expect(fromAgent.content).toEqual([text]);

      const edited = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${fromPhone.id}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "user-agent": MAC_DESKTOP_APP,
          },
          body: JSON.stringify({
            input: fromPhone.content,
            expectedUpdatedAt: fromPhone.updatedAt,
          }),
        },
      );
      expect(edited.status).toBe(200);
      expect(
        threadQueuedMessageSchema.parse(await readJson(edited)).content,
      ).toEqual([text, deviceNote("Mac")]);
    });
  });
});
