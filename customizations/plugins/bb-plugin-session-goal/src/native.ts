import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { applyNativeSnapshot, type GoalSnapshot, type SessionGoal } from "./model.js";
import type { GoalStore } from "./store.js";

const nativeGoalSchema = z.object({
  objective: z.string(),
  status: z.string(),
  tokenBudget: z.number().nullish(),
  tokensUsed: z.number().nullish(),
  timeUsedSeconds: z.number().nullish(),
});

export interface NativeTimelineGoal {
  objective: string;
  status: string;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
}

export async function readNativeGoal(
  bb: BbPluginApi,
  threadId: string,
): Promise<NativeTimelineGoal | null> {
  try {
    const timeline = await bb.sdk.threads.timeline({ threadId });
    const state = Object.entries(timeline.extensionStates).find(
      ([kind]) => kind === "goal" || kind.endsWith("/goal"),
    )?.[1];
    const goal = nativeGoalSchema.safeParse(state);
    if (!goal.success || !goal.data.objective.trim()) return null;
    return {
      objective: goal.data.objective,
      status: goal.data.status,
      tokenBudget: goal.data.tokenBudget ?? null,
      tokensUsed: goal.data.tokensUsed ?? 0,
      timeUsedSeconds: goal.data.timeUsedSeconds ?? 0,
    };
  } catch {
    return null;
  }
}

export async function syncNativeGoal(
  bb: BbPluginApi,
  store: GoalStore,
  threadId: string,
  publish?: (threadId: string) => void,
): Promise<{
  snapshot: GoalSnapshot;
  native: NativeTimelineGoal | null;
  changed: boolean;
}> {
  const native = await readNativeGoal(bb, threadId);
  const current = store.get(threadId);
  const now = Date.now();

  if (!native) {
    if (current.goal?.source === "native" && current.goal.status === "active") {
      const cleared = store.clear(threadId, now);
      publish?.(threadId);
      return { snapshot: cleared, native: null, changed: true };
    }
    return { snapshot: current, native: null, changed: false };
  }

  const merged = applyNativeSnapshot(current.goal, native, now);
  const prev = current.goal;
  const changed =
    !prev ||
    prev.text !== merged.text ||
    prev.status !== merged.status ||
    prev.nativeStatus !== merged.nativeStatus ||
    prev.source !== "native";

  if (!changed) {
    return { snapshot: current, native, changed: false };
  }

  const snapshot = store.save({
    threadId,
    updatedAt: now,
    goal: merged,
  });
  publish?.(threadId);
  return { snapshot, native, changed: true };
}

export function nativeOwnsContinuation(goal: SessionGoal | null): boolean {
  if (!goal) return false;
  return goal.source === "native" && goal.status === "active";
}

export async function clearNativeGoal(
  bb: BbPluginApi,
  threadId: string,
): Promise<{ attempted: boolean; ok: boolean; error?: string }> {
  try {
    const native = await readNativeGoal(bb, threadId);
    if (!native) return { attempted: false, ok: true };
    await bb.sdk.threads.clearGoal({ threadId });
    return { attempted: true, ok: true };
  } catch (error) {
    return {
      attempted: true,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
