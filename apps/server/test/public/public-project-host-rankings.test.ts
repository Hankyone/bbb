import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createProjectSource, noopNotifier, threads } from "@bb/db";
import { projectHostRankingsResponseSchema } from "@bb/server-contract";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("public project host rankings", () => {
  it("ranks each project's machines by their latest started thread, with copies behind upstream last", async () => {
    await withTestHarness(async (harness) => {
      const windows = seedHost(harness.deps, { id: "host-windows" });
      const mac = seedHost(harness.deps, { id: "host-mac" });
      const wsl = seedHost(harness.deps, { id: "host-wsl" });
      seedPrimaryHost(harness.deps, windows.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: mac.id,
        path: "/Users/me/app",
      });
      for (const [hostId, path] of [
        [windows.id, "C:\\Users\\me\\app"],
        [wsl.id, "/home/me/app"],
      ] as const) {
        createProjectSource(harness.db, noopNotifier, {
          projectId: project.id,
          type: "local_path",
          hostId,
          path,
        });
      }
      const startThreadOn = (hostId: string, createdAt: number) => {
        const environment = seedEnvironment(harness.deps, {
          hostId,
          projectId: project.id,
          path: `/tmp/worktree-${hostId}-${createdAt}`,
        });
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        harness.db
          .update(threads)
          .set({ createdAt, updatedAt: createdAt })
          .where(eq(threads.id, thread.id))
          .run();
      };
      const readRanking = async () => {
        const response = await harness.app.request(
          "/api/v1/project-host-rankings",
        );
        expect(response.status).toBe(200);
        const { projects } = projectHostRankingsResponseSchema.parse(
          await readJson(response),
        );
        return projects.find((entry) => entry.projectId === project.id)?.hosts;
      };

      expect(await readRanking()).toEqual([
        { hostId: mac.id, behind: false },
        { hostId: windows.id, behind: false },
        { hostId: wsl.id, behind: false },
      ]);

      startThreadOn(mac.id, 1_000);
      startThreadOn(wsl.id, 2_000);
      startThreadOn(wsl.id, 500);
      expect((await readRanking())?.map((host) => host.hostId)).toEqual([
        wsl.id,
        mac.id,
        windows.id,
      ]);

      harness.deps.checkoutStates.replaceForOwner("project-board", [
        {
          hostId: mac.id,
          path: "/Users/me/app",
          ahead: 0,
          behind: 7,
          dirty: 0,
        },
        {
          hostId: windows.id,
          path: "C:\\Users\\me\\app",
          ahead: 0,
          behind: 0,
          dirty: 0,
        },
      ]);
      expect(await readRanking()).toEqual([
        { hostId: wsl.id, behind: false },
        { hostId: windows.id, behind: false },
        { hostId: mac.id, behind: true },
      ]);
    });
  });
});
