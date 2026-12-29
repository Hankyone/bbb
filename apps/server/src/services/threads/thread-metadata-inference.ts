import { getEnvironment, getThread } from "@bb/db";
import type { PromptInput } from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  applyGeneratedThreadTitle,
  generateThreadMetadataWithOutcome,
  readTitleInput,
  sanitizeGeneratedTitle,
} from "./title-generation.js";
import { dispatchThreadRenameCommand } from "./thread-commands.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";
import { perDbRegistry } from "../lib/per-db-registry.js";
import { buildThreadRetitlePrompt } from "./thread-retitle.js";

const pendingTitles = new WeakMap<object, Map<string, Promise<void>>>();

interface ThreadTitleGenerationArgs {
  input: PromptInput[];
  projectId: string;
  threadId: string;
}

async function inferThreadTitle(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: ThreadTitleGenerationArgs,
): Promise<void> {
  const outcome = await generateThreadMetadataWithOutcome(deps, {
    input: await readTitleInput(deps, args),
    threadId: args.threadId,
  });
  const title = outcome.metadata?.title;
  if (
    !title ||
    !applyGeneratedThreadTitle(deps, { threadId: args.threadId, title })
  )
    return;
  const thread = getThread(deps.db, args.threadId);
  const environment = thread?.environmentId
    ? getEnvironment(deps.db, thread.environmentId)
    : null;
  if (
    !thread ||
    !environment ||
    (thread.status !== "active" && thread.status !== "idle")
  )
    return;
  dispatchThreadRenameCommand(deps, {
    environment: { id: environment.id, hostId: environment.hostId },
    providerId: thread.providerId,
    threadId: thread.id,
    title,
  });
}

export function startThreadTitleGeneration(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: ThreadTitleGenerationArgs,
): void {
  const pending = perDbRegistry(pendingTitles, deps.db);
  if (pending.has(args.threadId)) return;
  const settled = inferThreadTitle(deps, args)
    .catch((error) =>
      deps.logger.warn(
        {
          threadId: args.threadId,
          ...runtimeErrorLogFields(deps.config, error),
        },
        "Failed to generate thread title",
      ),
    )
    .finally(() => pending.delete(args.threadId));
  pending.set(args.threadId, settled);
}

export async function threadTitleSettled(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): Promise<void> {
  await perDbRegistry(pendingTitles, deps.db).get(threadId);
}

export async function inferAttachmentThreadTitle(
  deps: LoggedPendingInteractionWorkSessionDeps,
  threadId: string,
): Promise<void> {
  const thread = getThread(deps.db, threadId);
  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.title !== null ||
    thread.titleFallback !== null
  ) {
    return;
  }
  const prompt = buildThreadRetitlePrompt(deps.db, threadId);
  if (prompt === null) return;
  const outcome = await deps.aiServices.complete({
    task: "thread-title",
    label: "Attachment thread title generation",
    log: { threadId },
    prompt,
    quality: "fast",
  });
  if (!outcome.ok) return;
  const title = sanitizeGeneratedTitle(outcome.text);
  if (title === null || !applyGeneratedThreadTitle(deps, { threadId, title })) {
    return;
  }
  const titledThread = getThread(deps.db, threadId);
  const environment = titledThread?.environmentId
    ? getEnvironment(deps.db, titledThread.environmentId)
    : null;
  if (
    !titledThread ||
    !environment ||
    (titledThread.status !== "active" && titledThread.status !== "idle")
  ) {
    return;
  }
  dispatchThreadRenameCommand(deps, {
    environment: { id: environment.id, hostId: environment.hostId },
    providerId: titledThread.providerId,
    threadId,
    title,
  });
}
