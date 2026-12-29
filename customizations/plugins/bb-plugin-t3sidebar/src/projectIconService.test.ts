import { describe, expect, it, vi } from "vitest";
import {
  createProjectIconService,
  PROJECT_ICON_CONCURRENCY,
  ProjectIconHostUnavailableError,
} from "./projectIconService";

const projects = Array.from({ length: 12 }, (_, index) => ({
  id: `proj_${index}`,
  name: `Project ${index}`,
  sources: [{ hostId: "host_mac", path: `/project/${index}`, isDefault: true }],
}));

const FAVICON = {
  dataUri: "data:image/png;base64,a",
  svgData: null,
  kind: "favicon",
} as const;

describe("project icon service", () => {
  it("lists compact metadata without scanning project folders", async () => {
    let scans = 0;
    const service = createProjectIconService({
      listProjects: async () => projects,
      findIcon: async () => {
        scans += 1;
        return {
          dataUri: "data:image/png;base64,a",
          svgData: null,
          kind: "favicon",
        };
      },
      yieldToEventLoop: async () => {},
    });

    await expect(service.listMetadata()).resolves.toEqual(
      projects.map((project) => ({
        id: project.id,
        name: project.name,
        dataUri: null,
      })),
    );
    expect(scans).toBe(0);
  });

  it("coalesces repeated loads and reuses the cached icon", async () => {
    let projectLists = 0;
    let scans = 0;
    const service = createProjectIconService({
      listProjects: async () => {
        projectLists += 1;
        return projects;
      },
      findIcon: async () => {
        scans += 1;
        return {
          dataUri: "data:image/png;base64,a",
          svgData: null,
          kind: "favicon",
        };
      },
      yieldToEventLoop: async () => {},
    });

    const first = service.getIcon({ projectId: "proj_0" });
    const duplicate = service.getIcon({ projectId: "proj_0" });
    expect(await first).toEqual(await duplicate);
    await service.getIcon({ projectId: "proj_0" });
    expect(projectLists).toBe(1);
    expect(scans).toBe(1);
  });

  it("never scans more than the fixed concurrency at once", async () => {
    let active = 0;
    let peak = 0;
    const service = createProjectIconService({
      listProjects: async () => projects,
      findIcon: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return { dataUri: null, svgData: null, kind: "default" };
      },
      yieldToEventLoop: async () => {},
    });

    await Promise.all(
      projects.map((project) => service.getIcon({ projectId: project.id })),
    );
    expect(peak).toBe(PROJECT_ICON_CONCURRENCY);
  });

  it("reports an unreachable host instead of a missing icon and retries it later", async () => {
    let clock = 0;
    let macOnline = false;
    const attempts: string[] = [];
    const service = createProjectIconService({
      listProjects: async () => [
        {
          id: "mac_a",
          name: "Mac A",
          sources: [
            { hostId: "host_mac", path: "/Users/h/a", isDefault: true },
          ],
        },
        {
          id: "mac_b",
          name: "Mac B",
          sources: [{ hostId: "host_mac", path: "/Users/h/b" }],
        },
        {
          id: "win",
          name: "Windows",
          sources: [{ hostId: "host_win", path: "C:\\Users\\h\\win" }],
        },
      ],
      findIcon: async (source) => {
        attempts.push(source.path);
        if (source.hostId === "host_mac" && !macOnline) {
          throw new Error("Host is not connected");
        }
        return FAVICON;
      },
      hostRetryMs: 60_000,
      now: () => clock,
      yieldToEventLoop: async () => {},
    });

    await expect(service.getIcon({ projectId: "mac_a" })).rejects.toThrow(
      ProjectIconHostUnavailableError,
    );
    await expect(service.getIcon({ projectId: "mac_b" })).rejects.toThrow(
      ProjectIconHostUnavailableError,
    );
    await expect(service.getIcon({ projectId: "win" })).resolves.toEqual(
      FAVICON,
    );
    expect(attempts).toEqual(["/Users/h/a", "C:\\Users\\h\\win"]);

    macOnline = true;
    clock = 30_000;
    await expect(service.getIcon({ projectId: "mac_a" })).rejects.toThrow(
      ProjectIconHostUnavailableError,
    );
    clock = 60_001;
    await expect(service.getIcon({ projectId: "mac_a" })).resolves.toEqual(
      FAVICON,
    );
    await expect(service.getIcon({ projectId: "mac_b" })).resolves.toEqual(
      FAVICON,
    );
    expect(attempts).toHaveLength(4);
  });
});

describe("stored project icons", () => {
  it("serves the last stored icon while the project's machine is offline", async () => {
    const saved = new Map<string, typeof FAVICON>();
    let online = true;
    let clock = 0;
    const create = () =>
      createProjectIconService({
        listProjects: async () => projects.slice(0, 1),
        findIcon: async () => {
          if (!online) throw new Error("offline");
          return FAVICON;
        },
        stored: {
          read: (key) => saved.get(key) ?? null,
          write: (key, value) => void saved.set(key, value as typeof FAVICON),
        },
        now: () => clock,
        yieldToEventLoop: async () => {},
      });
    await expect(create().getIcon({ projectId: "proj_0" })).resolves.toEqual(
      FAVICON,
    );
    online = false;
    const restarted = create();
    await expect(restarted.getIcon({ projectId: "proj_0" })).resolves.toEqual(
      FAVICON,
    );
    clock += 1_000;
    await expect(restarted.getIcon({ projectId: "proj_0" })).resolves.toEqual(
      FAVICON,
    );
  });

  it("answers with the stored icon at once and reports a changed one", async () => {
    const saved = new Map([["host_mac\n/Users/h/a", FAVICON]]);
    const changed = { ...FAVICON, dataUri: "data:image/svg+xml,new" };
    let finish = () => {};
    let changes = 0;
    const service = createProjectIconService({
      listProjects: async () => [
        {
          id: "mac_a",
          name: "Mac A",
          sources: [{ hostId: "host_mac", path: "/Users/h/a" }],
        },
      ],
      findIcon: () =>
        new Promise((resolve) => {
          finish = () => resolve(changed);
        }),
      onIconChanged: () => {
        changes += 1;
      },
      stored: {
        read: (key) => saved.get(key) ?? null,
        write: (key, value) => void saved.set(key, value as typeof FAVICON),
      },
      yieldToEventLoop: async () => {},
    });
    await expect(service.getIcon({ projectId: "mac_a" })).resolves.toEqual(
      FAVICON,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish();
    await vi.waitFor(() => expect(changes).toBe(1));
    await expect(service.getIcon({ projectId: "mac_a" })).resolves.toEqual(
      changed,
    );
  });

  it("still reports an offline machine when no icon was ever stored", async () => {
    const service = createProjectIconService({
      listProjects: async () => projects.slice(0, 1),
      findIcon: async () => {
        throw new Error("offline");
      },
      stored: { read: () => null, write: () => {} },
      yieldToEventLoop: async () => {},
    });
    await expect(
      service.getIcon({ projectId: "proj_0" }),
    ).rejects.toBeInstanceOf(ProjectIconHostUnavailableError);
  });
});
