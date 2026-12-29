import { useQuery } from "@tanstack/react-query";
import type {
  ProjectHostRanking,
  ProjectHostRankingsResponse,
} from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { projectHostRankingsQueryKey } from "./query-keys";

const NO_RANKING: ProjectHostRanking["hosts"] = [];

function rankingsByProjectId(
  response: ProjectHostRankingsResponse,
): ReadonlyMap<string, ProjectHostRanking["hosts"]> {
  return new Map(
    response.projects.map((project) => [project.projectId, project.hosts]),
  );
}

export function useProjectHostRanking({
  enabled,
  projectId,
}: {
  enabled: boolean;
  projectId: string;
}): ProjectHostRanking["hosts"] {
  const query = useQuery({
    queryKey: projectHostRankingsQueryKey(),
    queryFn: ({ signal }) => sdk.projects.hostRankings({ signal }),
    select: rankingsByProjectId,
    enabled,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
  return query.data?.get(projectId) ?? NO_RANKING;
}
