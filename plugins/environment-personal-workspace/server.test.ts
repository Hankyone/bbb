import type { EnvironmentProviderRequirements } from "@get-bb/plugin/experimental";
import type {
  EnvironmentProviderCreateContext,
  EnvironmentProviderInputsSchema,
  EnvironmentProviderProgress,
} from "@get-bb/plugin/experimental";
import {
  createFakePluginHost,
  fakeService,
  makeHostResponse,
  startPlugin,
} from "@get-bb/plugin/testing";
import { describe, expect, it } from "vitest";
import plugin from "./server.js";
type Project = EnvironmentProviderCreateContext["project"];
import { PersonalFolders } from "./contract.js";
import { PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";
const HOST_ID = "host_a";
const PROJECT_ID = "personal";
const THREAD_ID = "thr_1";
const DATA_DIR = "/data/plugins/environment-personal-workspace/host-data";

function workspacePathFor(pathKey: string): string {
  return `${DATA_DIR}/workspaces/${pathKey}`;
}

const WORKSPACE_PATH = workspacePathFor(THREAD_ID);

const PROVISION_HOST = makeHostResponse({ id: HOST_ID, name: "Fake machine" });

const PERSONAL_PROJECT: Project = {
  id: PROJECT_ID,
  kind: "personal",
  name: "Personal",
  gitRemoteUrl: null,
  priority: 0,
  hidden: false,
  createdAt: 1,
  updatedAt: 1,
};

function createFakeWorkspaceHost() {
  const directories = new Set<string>();
  const archived = new Set<string>();
  return {
    directories,
    service: fakeService(PersonalFolders, {
      async create(_hostId, { pathKey }) {
        const path = workspacePathFor(pathKey);
        directories.add(path);
        return { path };
      },
      async restore(_hostId, input) {
        const path = input.path ?? workspacePathFor(input.pathKey);
        directories.add(path);
        return { path, restored: archived.delete(path) };
      },
      async remove(_hostId, { pathKey, path }) {
        const target = path ?? workspacePathFor(pathKey);
        const removed = directories.delete(target);
        if (removed) archived.add(target);
        return { removed };
      },
    }),
  };
}

async function setup() {
  const host = createFakeWorkspaceHost();
  const { bb, harness } = createFakePluginHost();
  await startPlugin(plugin, { bb, services: [host.service] });
  const provider = harness.registrations.environmentProviders.get(
    PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID,
  );
  if (provider?.apiVersion !== 2) throw new Error("Provider not registered");
  const steps: string[] = [];
  const logs: string[] = [];
  const report: EnvironmentProviderProgress = {
    step: (text) => steps.push(text),
    log: (text) => logs.push(text),
  };
  const context: EnvironmentProviderCreateContext<
    EnvironmentProviderRequirements,
    EnvironmentProviderInputsSchema
  > = {
    environment: { id: "env_test", name: null, projectId: PROJECT_ID },
    project: PERSONAL_PROJECT,
    host: PROVISION_HOST,
    projectCheckout: null,
    gitRemote: null,
    inputs: null,
    branchName: async () => "bb/test",
    setup: async () => {},
    adopt: async () => {},
    attempt: 1,
    pathKey: THREAD_ID,
    report,
    signal: new AbortController().signal,
  };
  return { host, harness, provider, context, steps, logs };
}

describe("personal workspace resource operations", () => {
  it("creates the directory for the path key core supplies", async () => {
    const f = await setup();
    expect(await f.provider.create(f.context)).toEqual({
      status: "created",
      path: WORKSPACE_PATH,
      ownsPath: true,
    });
    expect(f.steps).toEqual([]);
    expect([...f.host.directories]).toEqual([WORKSPACE_PATH]);
  });
  it("keeps distinct path keys in distinct directories", async () => {
    const f = await setup();
    await f.provider.create(f.context);
    await f.provider.create({ ...f.context, pathKey: "second" });
    expect(f.host.directories.size).toBe(2);
  });
  it("removes the directory core supplies", async () => {
    const f = await setup();
    await f.provider.create(f.context);
    await f.provider.remove({
      environment: null,
      hostId: HOST_ID,
      path: WORKSPACE_PATH,
      pathKey: THREAD_ID,
      resource: null,
      attempt: 1,
      report: f.context.report,
      signal: new AbortController().signal,
    });
    expect(f.host.directories.size).toBe(0);
  });
  it("removes an interrupted directory by path key before core knows its path", async () => {
    const f = await setup();
    await f.provider.create(f.context);
    await f.provider.remove({
      environment: null,
      hostId: HOST_ID,
      path: null,
      pathKey: THREAD_ID,
      resource: null,
      attempt: 1,
      report: f.context.report,
      signal: new AbortController().signal,
    });
    expect(f.host.directories.size).toBe(0);
  });
  it("restores the archived files into the previous folder", async () => {
    const f = await setup();
    await f.provider.create(f.context);
    await f.provider.remove({
      environment: null,
      hostId: HOST_ID,
      path: WORKSPACE_PATH,
      pathKey: THREAD_ID,
      resource: null,
      attempt: 1,
      report: f.context.report,
      signal: new AbortController().signal,
    });
    if (f.provider.restore === null) throw new Error("No restore");
    expect(
      await f.provider.restore({
        ...f.context,
        attempt: 2,
        pathKey: `${THREAD_ID}-2`,
        previous: {
          environment: {
            id: "env-retired",
            name: null,
            projectId: PROJECT_ID,
            hostId: HOST_ID,
            path: WORKSPACE_PATH,
            isGitRepo: false,
            isWorktree: false,
            branchName: null,
            baseBranch: null,
            defaultBranch: null,
            mergeBaseBranch: null,
            status: "destroyed",
            statusMessage: null,
            heldBy: null,
            additionalPaths: [],
            environmentProviderId: PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID,
            lifecycle: {
              phase: "destroyed",
              retireAt: null,
              teardown: { status: "removed", attempt: 1, needsRecovery: false },
            },
            hostLifecycle: "active",
            environmentProviderSelection: null,
            environmentProviderInstanceKey: THREAD_ID,
            managed: true,
            workspaceProvisionType: "personal",
            createdAt: 1,
            updatedAt: 2,
          },
          resource: null,
        },
      }),
    ).toEqual({ status: "created", path: WORKSPACE_PATH, ownsPath: true });
    expect(f.host.directories.has(WORKSPACE_PATH)).toBe(true);
    expect(f.logs).toEqual([
      "Restored the files this workspace had when it was archived.",
    ]);
  });
});
