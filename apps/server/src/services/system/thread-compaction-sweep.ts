import { performance } from "node:perf_hooks";
import {
  advanceThreadCompaction,
  pickThreadToCompact,
  type ThreadCompactionPosition,
} from "@bb/db";
import type { AppDeps } from "../../types.js";
import { runEventLoopWorkSync } from "./event-loop-work.js";
import { defineScanSweep, type ItemSweep } from "./item-sweep.js";

export const THREAD_COMPACTION_SWEEP_CADENCE_MS = 60_000;
const THREAD_COMPACTION_SWEEP_BUDGET_MS = 3_000;
const THREAD_COMPACTION_REST_MS = 20;

export function threadCompactionSweep(
  deps: Pick<AppDeps, "db" | "logger">,
  now: number,
): ItemSweep {
  const startedAt = performance.now();
  const withinBudget = () =>
    performance.now() - startedAt < THREAD_COMPACTION_SWEEP_BUDGET_MS;
  return defineScanSweep<string>({
    name: "archived-thread-compaction",
    concurrency: 1,
    list: ({ excludedKeys }) => {
      if (!withinBudget()) return [];
      const threadId = pickThreadToCompact(deps.db, {
        excludedThreadIds: excludedKeys,
        now,
      });
      return threadId === null ? [] : [threadId];
    },
    key: (threadId) => threadId,
    process: async (threadId) => {
      let position: ThreadCompactionPosition | null = {
        afterKey: 0,
        step: "prompts",
        threadId,
      };
      while (position !== null) {
        const from: ThreadCompactionPosition = position;
        position = runEventLoopWorkSync(
          "sweep:archived-thread-compaction",
          () => advanceThreadCompaction(deps.db, from, now),
        );
        if (position !== null || withinBudget())
          await new Promise<void>((resolve) =>
            setTimeout(resolve, THREAD_COMPACTION_REST_MS),
          );
      }
    },
  });
}
