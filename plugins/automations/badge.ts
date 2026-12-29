import { useCallback, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useEvent, useService } from "@get-bb/plugin/app";
import type { Badge } from "@get-bb/plugin/experimental-ui";
import { useRealtimeConnectionState } from "@get-bb/plugin/ui";
import { Automations } from "./src/contract.js";
import type { FailingAutomationsResponse } from "./src/schemas.js";
import { automationQueryClient } from "./automation-route.js";

const FAILING_QUERY_KEY = ["automations-failing"];
const NONE: FailingAutomationsResponse["automations"] = [];

export function useFailingAutomations(): FailingAutomationsResponse["automations"] {
  const automations = useService(Automations);
  const { data } = useQuery(
    {
      queryKey: FAILING_QUERY_KEY,
      queryFn: () => automations.failing(),
      staleTime: 60_000,
      retry: false,
    },
    automationQueryClient,
  );
  const refresh = useCallback(() => {
    void automationQueryClient.invalidateQueries(
      { queryKey: FAILING_QUERY_KEY },
      { cancelRefetch: false },
    );
  }, []);
  useEvent(Automations, "changed", refresh);
  const connection = useRealtimeConnectionState();
  const previousConnection = useRef(connection);
  useEffect(() => {
    const previous = previousConnection.current;
    previousConnection.current = connection;
    if (previous === "reconnecting" && connection === "connected") refresh();
  }, [connection, refresh]);
  return data?.automations ?? NONE;
}

export function useAutomationsBadge(): Badge | null {
  const failing = useFailingAutomations();
  const first = failing[0];
  if (first === undefined) return null;
  return failing.length === 1
    ? {
        tone: "warning",
        label: `${first.name} failed`,
        subPath: `${first.projectId}/${first.id}`,
      }
    : { tone: "warning", label: `${failing.length} automations failed` };
}
