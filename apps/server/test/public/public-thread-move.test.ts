import {
  acquireProjectAttachmentOwnership,
  getEnvironment,
  getProjectAttachment,
  getThread,
  projectAttachmentThreads,
  projectAttachments,
} from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { moveThreadsResponseSchema } from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { storeAttachment } from "../../src/services/projects/attachments.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../../src/services/environments/environment-provider-ids.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

async function move(
  harness: TestAppHarness,
  threadIds: string[],
  projectId: string,
) {
  const response = await harness.app.request("/api/v1/threads/move", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadIds, projectId }),
  });
  return { status: response.status, body: await readJson(response) };
}

function seedPersonalThread(
  harness: TestAppHarness,
  hostId: string,
  path: string,
) {
  const environment = seedEnvironment(harness.deps, {
    hostId,
    projectId: PERSONAL_PROJECT_ID,
    path,
    environmentProviderId: DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
  });
  const thread = seedThread(harness.deps, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: environment.id,
  });
  return { environment, thread };
}

describe("POST /threads/move", () => {
  it("moves threads with their sub-threads and workspaces, leaving others behind", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/move-target",
      });
      const first = seedPersonalThread(harness, host.id, "/tmp/ws-1");
      const child = seedThread(harness.deps, {
        projectId: PERSONAL_PROJECT_ID,
        environmentId: first.environment.id,
        parentThreadId: first.thread.id,
      });
      const second = seedPersonalThread(harness, host.id, "/tmp/ws-2");
      const stays = seedPersonalThread(harness, host.id, "/tmp/ws-3");

      const { status, body } = await move(
        harness,
        [first.thread.id, second.thread.id],
        project.id,
      );

      expect(status).toBe(200);
      const result = moveThreadsResponseSchema.parse(body);
      expect([...result.movedThreadIds].sort()).toEqual(
        [first.thread.id, child.id, second.thread.id].sort(),
      );
      for (const id of [first.thread.id, child.id, second.thread.id]) {
        expect(getThread(harness.db, id)?.projectId).toBe(project.id);
      }
      for (const id of [first.environment.id, second.environment.id]) {
        expect(getEnvironment(harness.db, id)?.projectId).toBe(project.id);
      }
      expect(getThread(harness.db, stays.thread.id)?.projectId).toBe(
        PERSONAL_PROJECT_ID,
      );
      expect(getEnvironment(harness.db, stays.environment.id)?.projectId).toBe(
        PERSONAL_PROJECT_ID,
      );

      const back = await move(harness, [first.thread.id], PERSONAL_PROJECT_ID);
      expect(back.status).toBe(200);
      expect(getThread(harness.db, child.id)?.projectId).toBe(
        PERSONAL_PROJECT_ID,
      );
    });
  });

  it("refuses to split a workspace shared with a thread that stays, and changes nothing", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/move-target",
      });
      const first = seedPersonalThread(harness, host.id, "/tmp/ws-shared");
      const sibling = seedThread(harness.deps, {
        projectId: PERSONAL_PROJECT_ID,
        environmentId: first.environment.id,
        title: "Sibling",
      });

      const { status, body } = await move(
        harness,
        [first.thread.id],
        project.id,
      );

      expect(status).toBe(409);
      expect(JSON.stringify(body)).toContain(sibling.id);
      expect(getThread(harness.db, first.thread.id)?.projectId).toBe(
        PERSONAL_PROJECT_ID,
      );
      expect(getEnvironment(harness.db, first.environment.id)?.projectId).toBe(
        PERSONAL_PROJECT_ID,
      );
    });
  });

  it("refuses to move project-folder threads into Personal", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/move-source",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/move-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const { status } = await move(harness, [thread.id], PERSONAL_PROJECT_ID);

      expect(status).toBe(409);
      expect(getThread(harness.db, thread.id)?.projectId).toBe(project.id);
    });
  });

  it("copies the attachments a moved thread owns into the target project", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/move-target",
      });
      const { thread } = seedPersonalThread(harness, host.id, "/tmp/ws-att");
      const uploaded = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        PERSONAL_PROJECT_ID,
        new File(["hello"], "notes.txt", { type: "text/plain" }),
      );
      acquireProjectAttachmentOwnership(harness.db, thread.id, [uploaded.path]);

      const { status } = await move(harness, [thread.id], project.id);

      expect(status).toBe(200);
      const copied = getProjectAttachment(harness.db, project.id, uploaded.path);
      expect(copied?.readyAt).not.toBeNull();
      const owned = harness.db
        .select({ projectId: projectAttachments.projectId })
        .from(projectAttachmentThreads)
        .innerJoin(
          projectAttachments,
          eq(projectAttachments.id, projectAttachmentThreads.attachmentId),
        )
        .where(eq(projectAttachmentThreads.threadId, thread.id))
        .all();
      expect(owned).toEqual([{ projectId: project.id }]);
    });
  });
});
