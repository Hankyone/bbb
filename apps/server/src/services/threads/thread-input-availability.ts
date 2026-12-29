import { getEnvironment } from "@bb/db";
import {
  threadInputAvailabilitySchema,
  type Thread,
  type ThreadInputAvailability,
} from "@bb/domain";
import type { WorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { getLastProviderThreadId } from "./thread-events.js";

type AvailabilityDeps = Pick<WorkSessionDeps, "db" | "providerRegistry">;

export async function getThreadInputAvailability(
  deps: AvailabilityDeps,
  thread: Thread,
): Promise<ThreadInputAvailability> {
  const check = deps.providerRegistry.get(
    thread.providerId,
  )?.getThreadInputAvailability;
  if (!check) return { status: "available" };
  const providerThreadId = getLastProviderThreadId(deps, thread.id);
  if (!providerThreadId) return { status: "available" };
  const environment = thread.environmentId
    ? getEnvironment(deps.db, thread.environmentId)
    : null;
  if (!environment)
    return {
      status: "unavailable",
      message: "This thread has no available workspace.",
    };
  try {
    return threadInputAvailabilitySchema.parse(
      await check({
        threadId: thread.id,
        providerThreadId,
        hostId: environment.hostId,
      }),
    );
  } catch {
    return {
      status: "unavailable",
      message: "Cannot check session availability. Reconnecting to the host…",
    };
  }
}

export async function assertThreadInputAvailable(
  deps: AvailabilityDeps,
  thread: Thread,
): Promise<void> {
  const availability = await getThreadInputAvailability(deps, thread);
  if (availability.status !== "available") {
    throw new ApiError(409, "thread_input_unavailable", availability.message);
  }
}
