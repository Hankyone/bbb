import { defineRpcContract } from "@get-bb/plugin-sdk";
import { experimental_useRpcKeyedQuery as useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import { z } from "zod";

const threadRecapStatusSchema = z.object({
  state: z.enum(["needs_you", "look", "waiting", "done"]),
  phrase: z.string(),
  generatedAt: z.number(),
});
export type ThreadRecapStatus = z.infer<typeof threadRecapStatusSchema>;
export type RecapStatuses = Readonly<Record<string, ThreadRecapStatus | null>>;

const recapStatusContract = defineRpcContract({
  recap_statuses: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(z.string(), threadRecapStatusSchema.nullable()),
    keyTags: (threadId) => [`recap-status:${threadId}`],
  },
});

const NO_STATUSES: RecapStatuses = {};

export function useRecapStatuses(threadIds: readonly string[]): RecapStatuses {
  const { data } = useRpcKeyedQuery({
    pluginId: "bb-recap",
    contract: recapStatusContract,
    method: "recap_statuses",
    keys: threadIds,
  });
  return data ?? NO_STATUSES;
}
