import { applyThreadMove, planThreadMove } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import type {
  MoveThreadsRequest,
  MoveThreadsResponse,
} from "@bb/server-contract";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { copyProjectAttachments } from "../projects/attachments.js";
import {
  requirePublicProject,
  requirePublicThread,
} from "../lib/entity-lookup.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";

function describeThreads(
  sharers: ReadonlyArray<{ threadId: string; title: string | null }>,
): string {
  const names = sharers
    .slice(0, 5)
    .map((sharer) =>
      sharer.title ? `"${sharer.title}" (${sharer.threadId})` : sharer.threadId,
    );
  const more = sharers.length > 5 ? ` and ${sharers.length - 5} more` : "";
  return `${names.join(", ")}${more}`;
}

export async function moveThreadsToProject(
  deps: Pick<AppDeps, "config" | "db" | "hub" | "logger">,
  request: MoveThreadsRequest,
): Promise<MoveThreadsResponse> {
  const target = requirePublicProject(deps.db, request.projectId);
  for (const threadId of request.threadIds) {
    requirePublicThread(deps.db, threadId);
  }
  const plan = planThreadMove(deps.db, request.threadIds, target.id);
  if (plan.threads.length === 0) {
    return { movedThreadIds: [], movedEnvironmentIds: [] };
  }
  if (plan.workspaceSharers.length > 0) {
    throw new ApiError(
      409,
      "thread_move_shared_workspace",
      `These threads share a workspace with threads that are not being moved: ${describeThreads(plan.workspaceSharers)}. Move them together.`,
      {
        details: {
          threadIds: plan.workspaceSharers.map((sharer) => sharer.threadId),
        },
      },
    );
  }
  if (plan.pathConflicts.length > 0) {
    throw new ApiError(
      409,
      "thread_move_workspace_conflict",
      `${target.name} already has a workspace at ${plan.pathConflicts
        .map((conflict) => conflict.path)
        .join(", ")}.`,
    );
  }
  if (
    target.id === PERSONAL_PROJECT_ID &&
    plan.environments.some(
      (environment) =>
        environment.environmentProviderId !==
        DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
    )
  ) {
    throw new ApiError(
      409,
      "thread_move_project_workspace",
      "Only threads with a personal workspace can move to Personal; these threads work in a project folder.",
    );
  }
  const pathsBySource = new Map<string, string[]>();
  for (const attachment of plan.attachments) {
    const paths = pathsBySource.get(attachment.sourceProjectId) ?? [];
    paths.push(attachment.storedPath);
    pathsBySource.set(attachment.sourceProjectId, paths);
  }
  for (const [sourceProjectId, paths] of pathsBySource) {
    for (const path of paths) {
      try {
        await copyProjectAttachments(
          deps.db,
          deps.config.dataDir,
          sourceProjectId,
          target.id,
          [path],
        );
      } catch (error) {
        deps.logger.warn(
          `Could not copy attachment ${path} from project ${sourceProjectId} to ${target.id} while moving threads: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  applyThreadMove(deps.db, deps.hub, plan, target.id);
  return {
    movedThreadIds: plan.threads.map((thread) => thread.id),
    movedEnvironmentIds: plan.environments.map((environment) => environment.id),
  };
}
