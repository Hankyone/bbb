import { z } from "zod";
import {
  listProjectHostActivity,
  listProjectSourcesByProjectIds,
  listPublicProjects,
} from "@bb/db";
import type { ProjectSource } from "@bb/domain";
import type {
  ProjectHostRanking,
  ProjectHostRankingsResponse,
} from "@bb/server-contract";
import type { AppDeps } from "../../types.js";
import { resolvePrimaryHostId } from "../hosts/primary-host.js";

const checkoutCountSchema = z.number().int().nonnegative();

export const checkoutStatesSchema = z.array(
  z
    .object({
      hostId: z.string().min(1),
      path: z.string().min(1),
      ahead: checkoutCountSchema,
      behind: checkoutCountSchema,
      dirty: checkoutCountSchema,
    })
    .strict(),
);
type ReportedCheckoutState = z.infer<typeof checkoutStatesSchema>[number];
export type CheckoutState = Pick<
  ReportedCheckoutState,
  "ahead" | "behind" | "dirty"
>;

function checkoutKey(hostId: string, path: string): string {
  return `${hostId}\0${path}`;
}

export class CheckoutStateRegistry {
  private readonly statesByOwner = new Map<
    string,
    ReadonlyMap<string, CheckoutState>
  >();

  replaceForOwner(
    ownerId: string,
    states: readonly ReportedCheckoutState[],
  ): void {
    this.statesByOwner.set(
      ownerId,
      new Map(
        states.map(({ hostId, path, ahead, behind, dirty }) => [
          checkoutKey(hostId, path),
          { ahead, behind, dirty },
        ]),
      ),
    );
  }

  clearOwner(ownerId: string): void {
    this.statesByOwner.delete(ownerId);
  }

  get(hostId: string, path: string): CheckoutState | undefined {
    const key = checkoutKey(hostId, path);
    for (const states of this.statesByOwner.values()) {
      const state = states.get(key);
      if (state !== undefined) return state;
    }
    return undefined;
  }
}

const NEWEST_WORK = 0;
const CURRENT = 1;
const UNKNOWN = 2;

function checkoutTier(state: CheckoutState | undefined): number {
  if (state === undefined) return UNKNOWN;
  return state.ahead > 0 || state.dirty > 0 ? NEWEST_WORK : CURRENT;
}

export function rankProjectHosts({
  checkoutStates,
  lastStartedAtByHostId,
  primaryHostId,
  sources,
}: {
  checkoutStates: Pick<CheckoutStateRegistry, "get">;
  lastStartedAtByHostId: ReadonlyMap<string, number>;
  primaryHostId: string | null;
  sources: readonly ProjectSource[];
}): ProjectHostRanking["hosts"] {
  return sources
    .map((source, index) => {
      const state = checkoutStates.get(source.hostId, source.path);
      return {
        hostId: source.hostId,
        behind: state !== undefined && state.behind > 0,
        tier: checkoutTier(state),
        lastStartedAt: lastStartedAtByHostId.get(source.hostId) ?? 0,
        placement: source.isDefault
          ? 0
          : source.hostId === primaryHostId
            ? 1
            : 2,
        index,
      };
    })
    .sort(
      (left, right) =>
        Number(left.behind) - Number(right.behind) ||
        right.lastStartedAt - left.lastStartedAt ||
        left.tier - right.tier ||
        left.placement - right.placement ||
        left.index - right.index,
    )
    .map(({ hostId, behind }) => ({ hostId, behind }));
}

export function buildProjectHostRankings(
  deps: Pick<AppDeps, "checkoutStates" | "config" | "db" | "hub">,
): ProjectHostRankingsResponse {
  const projectIds = listPublicProjects(deps.db).map((project) => project.id);
  const sourcesByProjectId = new Map<string, ProjectSource[]>();
  for (const source of listProjectSourcesByProjectIds(deps.db, projectIds)) {
    const sources = sourcesByProjectId.get(source.projectId) ?? [];
    sources.push(source);
    sourcesByProjectId.set(source.projectId, sources);
  }
  const activityByProjectId = new Map<string, Map<string, number>>();
  for (const activity of listProjectHostActivity(deps.db, projectIds)) {
    const byHostId =
      activityByProjectId.get(activity.projectId) ?? new Map<string, number>();
    byHostId.set(activity.hostId, activity.lastStartedAt);
    activityByProjectId.set(activity.projectId, byHostId);
  }
  const primaryHostId = resolvePrimaryHostId(deps);
  return {
    projects: [...sourcesByProjectId].map(([projectId, sources]) => ({
      projectId,
      hosts: rankProjectHosts({
        checkoutStates: deps.checkoutStates,
        lastStartedAtByHostId: activityByProjectId.get(projectId) ?? new Map(),
        primaryHostId,
        sources,
      }),
    })),
  };
}
