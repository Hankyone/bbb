import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { backupState, trashFolder } from "./lib/backup";
import { projectBoardHostContract } from "./lib/contract";
import { findProjectIcon } from "./lib/findProjectIcon";
import { pullBranch, pushBranch } from "./lib/gitSync";
import { git, gitText, inspectRepo, mapPool } from "./lib/inspect";

const INSPECT_CONCURRENCY = 8;

export default experimental_defineHostEntry({
  contract: projectBoardHostContract,
  handlers: {
    inspectMany: async ({ repos }) => ({
      results: await mapPool(
        repos,
        INSPECT_CONCURRENCY,
        async ({ path, maxFetchAgeMs }) => {
          try {
            return { path, state: await inspectRepo(path, maxFetchAgeMs) };
          } catch (error) {
            return {
              path,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        },
      ),
    }),
    icon: ({ path }) => ({ dataUri: findProjectIcon(path).dataUri }),
    async stageAll({ path }) {
      await git(path, ["add", "-A"]);
      const [stat, diff] = await Promise.all([
        gitText(path, ["diff", "--cached", "--stat"]),
        gitText(path, ["diff", "--cached"], 12_000),
      ]);
      return { stat, diff };
    },
    async commit({ path, message }) {
      await git(path, ["commit", "-m", message]);
      return {};
    },
    async push({ path }) {
      await pushBranch(path);
      return {};
    },
    async pull({ path, merge }) {
      await pullBranch(path, merge);
      return {};
    },
    backupState: ({ path }) => backupState(path),
    async trash({ path }) {
      await trashFolder(path);
      return {};
    },
  },
});
