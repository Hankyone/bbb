import { defineRpcContract } from "@get-bb/plugin-sdk";
import {
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";

const githubPrStatusRpcContract = defineRpcContract({
  pullRequests: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(
      z.string(),
      z.discriminatedUnion("outcome", [
        z.object({
          outcome: z.literal("available"),
          pullRequest: z.object({
            number: z.number(),
            title: z.string(),
            url: z.string(),
            state: z.enum(["draft", "open", "merged", "closed"]),
            attention: z.string(),
          }),
        }),
        z.object({ outcome: z.literal("absent") }),
        z.object({ outcome: z.literal("unavailable"), message: z.string() }),
      ]),
    ),
  },
});

export type ThreadPullRequest = {
  number: number;
  title: string;
  url: string;
  state: "draft" | "open" | "merged" | "closed";
  attention: string;
};

export function useThreadPullRequest(
  thread: PluginSidebarThread,
): ThreadPullRequest | null {
  const environmentId = thread.environment?.id;
  const { data } = useRpcKeyedQuery({
    pluginId: "bb--github-pr-status",
    contract: githubPrStatusRpcContract,
    method: "pullRequests",
    keys: environmentId ? [environmentId] : [],
  });
  const row = environmentId ? data?.[environmentId] : undefined;
  return row?.outcome === "available" ? row.pullRequest : null;
}
