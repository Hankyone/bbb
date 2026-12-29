import { getThread, threadSearchSegments, type DbConnection } from "@bb/db";
import { threadSchema } from "@bb/domain";
import { apiErrorSchema } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import { registerFakeAiService } from "../helpers/ai-services.js";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function seedMessages(
  db: DbConnection,
  threadId: string,
  messages: readonly (readonly [
    "user_message" | "assistant_message",
    string,
  ])[],
): void {
  messages.forEach(([sourceKind, text], index) => {
    db.insert(threadSearchSegments)
      .values({
        id: `${threadId}:${sourceKind}:event:${index + 1}`,
        threadId,
        sourceKind,
        sourceKey: `event:${index + 1}`,
        sourceSeq: index + 1,
        text,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  });
}

function seedRetitleThread(harness: TestAppHarness, title: string | null) {
  const { host } = seedHostSession(harness.deps, { id: "host-retitle" });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/retitle-project",
  });
  return seedThread(harness.deps, { projectId: project.id, title });
}

function retitle(harness: TestAppHarness, threadId: string) {
  return harness.app.request(`/api/v1/threads/${threadId}/retitle`, {
    method: "POST",
  });
}

describe("thread retitle", () => {
  it("names the thread from its latest messages in conversation order", async () => {
    await withTestHarness(async (harness) => {
      const prompts: string[] = [];
      const qualities: string[] = [];
      registerFakeAiService(harness.deps.aiServices, {
        id: "codex",
        pluginId: "provider-codex",
        complete: async (prompt, options) => {
          prompts.push(prompt);
          qualities.push(options.experimental_quality);
          return '"🧭 Sidebar retitle button"';
        },
      });
      await harness.deps.aiServices.select({
        task: "thread-title",
        selection: { mode: "off" },
      });
      const thread = seedRetitleThread(harness, "Fix login bug");
      seedMessages(harness.db, thread.id, [
        ["user_message", "The login form rejects valid passwords"],
        ["assistant_message", "Fixed the password comparison"],
        ["user_message", "Now add a sidebar button"],
        ["assistant_message", "Added the retitle button"],
      ]);

      const response = await retitle(harness, thread.id);

      expect(response.status).toBe(200);
      expect(threadSchema.parse(await readJson(response)).title).toBe(
        "🧭 Sidebar retitle button",
      );
      expect(getThread(harness.db, thread.id)?.title).toBe(
        "🧭 Sidebar retitle button",
      );
      expect(prompts[0]).toContain(
        [
          "User: The login form rejects valid passwords",
          "Agent: Fixed the password comparison",
          "User: Now add a sidebar button",
          "Agent: Added the retitle button",
        ].join("\n"),
      );
      expect(prompts[0]).not.toContain("left out");
      expect(qualities).toEqual(["thorough"]);
    });
  });

  it("leaves out early work in a long thread and keeps the user's latest requests through a busy agent turn", async () => {
    await withTestHarness(async (harness) => {
      const prompts: string[] = [];
      registerFakeAiService(harness.deps.aiServices, {
        id: "codex",
        pluginId: "provider-codex",
        complete: async (prompt) => {
          prompts.push(prompt);
          return "📄 Long thread";
        },
      });
      const thread = seedRetitleThread(harness, null);
      seedMessages(harness.db, thread.id, [
        ...Array.from(
          { length: 20 },
          (_, index) =>
            [
              "user_message",
              `request ${index + 1} ${"x".repeat(250)}`,
            ] as const,
        ),
        ...Array.from(
          { length: 10 },
          (_, index) => ["assistant_message", `update ${index + 1}`] as const,
        ),
      ]);

      expect((await retitle(harness, thread.id)).status).toBe(200);

      const [prompt = ""] = prompts;
      expect(prompt).not.toContain("User: request 1 ");
      expect(prompt).not.toContain("User: request 14 ");
      expect(prompt).toContain(
        "(earlier messages left out)\nUser: request 15 ",
      );
      expect(prompt).toContain("User: request 20 ");
      expect(prompt).not.toContain("Agent: update 7");
      expect(prompt).toContain(
        "Agent: update 8\nAgent: update 9\nAgent: update 10",
      );
    });
  });

  it("keeps the title and reports a conflict when there is nothing to name", async () => {
    await withTestHarness(async (harness) => {
      registerFakeAiService(harness.deps.aiServices, {
        id: "codex",
        pluginId: "provider-codex",
        complete: async () => "🧭 Should not be used",
      });
      const thread = seedRetitleThread(harness, "Original");

      const empty = await retitle(harness, thread.id);
      expect(empty.status).toBe(409);
      expect(apiErrorSchema.parse(await readJson(empty)).message).toBe(
        "This thread has no messages to title yet",
      );

      seedMessages(harness.db, thread.id, [["user_message", "Do the thing"]]);
      await harness.deps.aiServices.select({
        task: "thread-retitle",
        selection: { mode: "off" },
      });
      const off = await retitle(harness, thread.id);
      expect(off.status).toBe(409);
      expect(getThread(harness.db, thread.id)?.title).toBe("Original");
    });
  });

  it("keeps the title when the AI service fails", async () => {
    await withTestHarness(async (harness) => {
      registerFakeAiService(harness.deps.aiServices, {
        id: "codex",
        pluginId: "provider-codex",
        complete: async () => {
          throw new Error("rate limited");
        },
      });
      const thread = seedRetitleThread(harness, "Original");
      seedMessages(harness.db, thread.id, [["user_message", "Do the thing"]]);

      const response = await retitle(harness, thread.id);

      expect(response.status).toBe(503);
      expect(apiErrorSchema.parse(await readJson(response)).code).toBe(
        "title_generation_failed",
      );
      expect(getThread(harness.db, thread.id)?.title).toBe("Original");
    });
  });
});
