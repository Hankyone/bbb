import { EnvironmentProviders } from "@get-bb/plugin/experimental";
import type { EnvironmentProviderCreateResult } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { PersonalFolders } from "./contract.js";
import { PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";

function failed(
  error: unknown,
  signal: AbortSignal,
): EnvironmentProviderCreateResult {
  if (signal.aborted) throw error;
  return {
    status: "failed",
    message: error instanceof Error ? error.message : String(error),
  };
}

export default definePlugin({
  inject: [EnvironmentProviders, PersonalFolders],
  apply(ctx) {
    const folders = ctx.environmentPersonalWorkspaceFolders;
    ctx.environmentProviders.register({
      apiVersion: 2,
      id: PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID,
      displayName: "Personal folder",
      description: "Create a personal directory without a project.",
      icon: "Folder",
      requires: { projectless: true },
      async create({ host: machine, pathKey, signal }) {
        try {
          const created = await folders.create(
            machine.id,
            { pathKey },
            { signal },
          );
          return {
            status: "created",
            ownsPath: true,
            path: created.path,
          };
        } catch (error) {
          return failed(error, signal);
        }
      },
      async restore(context) {
        const { host: machine, pathKey, report, signal } = context;
        report.step("Restoring personal workspace…");
        try {
          const restored = await folders.restore(
            machine.id,
            { pathKey, path: context.previous.environment.path },
            { signal },
          );
          report.log(
            restored.restored
              ? "Restored the files this workspace had when it was archived."
              : "No archived files were found, so the workspace starts empty.",
          );
          return { status: "created", ownsPath: true, path: restored.path };
        } catch (error) {
          return failed(error, signal);
        }
      },
      async remove({ hostId, path, pathKey, signal }) {
        if (hostId === null) {
          return {
            status: "failed",
            message: "The personal folder's machine is unknown",
          };
        }
        try {
          await folders.remove(hostId, { pathKey, path }, { signal });
          return { status: "removed" };
        } catch (error) {
          if (signal.aborted) throw error;
          return {
            status: "failed",
            message: error instanceof Error ? error.message : String(error),
          };
        }
      },
    });
  },
});
