import { useQuery } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";

const AVAILABLE_RECHECK_MS = 15_000;
const UNAVAILABLE_RECHECK_MS = 3_000;

export function useThreadInputAvailability(threadId: string | null) {
  const query = useQuery({
    queryKey: ["thread-input-availability", threadId],
    queryFn: ({ signal }) => {
      if (threadId === null) throw new Error("A thread is required");
      return sdk.threads.inputAvailability({ threadId, signal });
    },
    enabled: threadId !== null,
    staleTime: 1_000,
    refetchInterval: ({ state }) =>
      state.status === "success" && state.data?.status === "available"
        ? AVAILABLE_RECHECK_MS
        : UNAVAILABLE_RECHECK_MS,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  if (threadId === null) return null;
  if (query.isError)
    return "Cannot check session availability. Reconnecting to the host…";
  if (!query.data) return "Checking session availability…";
  return query.data.status === "available" ? null : query.data.message;
}
