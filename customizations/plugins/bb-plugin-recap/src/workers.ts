import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const WORKER_TITLE = "Recap worker";

const CLEANUP_KEY = "worker-cleanup";
const CHECK_MS = 60_000;
const PASS_EVERY_MS = 60 * 60_000;
const INSTALL_WATCH_MS = 20 * 60_000;
const PAGE = 20;
const BATCH = 10;
const BATCH_PAUSE_MS = 500;
const MAX_ERRORS_IN_A_ROW = 5;
const SETTLED = new Set(["idle", "error"]);

const cleanupStateSchema = z.object({
  since: z.number(),
  backedUp: z.boolean(),
});
type CleanupState = z.infer<typeof cleanupStateSchema>;

type Listed = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["list"]>
>[number];

export type PassResult = {
  deleted: number;
  kept: number;
  failed: number;
  stopped: boolean;
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

export function createRecapWorkers(bb: BbPluginApi) {
  const threads = bb.sdk.threads;
  const inUse = new Set<string>();

  const isSettledWorker = (
    thread: Pick<
      Listed,
      | "title"
      | "visibility"
      | "originPluginId"
      | "originKind"
      | "sourceThreadId"
      | "pinnedAt"
      | "deletedAt"
      | "status"
    >,
  ) =>
    thread.title === WORKER_TITLE &&
    thread.visibility === "hidden" &&
    thread.originPluginId === bb.pluginId &&
    thread.originKind === null &&
    thread.sourceThreadId === null &&
    thread.pinnedAt === null &&
    thread.deletedAt === null &&
    SETTLED.has(thread.status);

  const remove = async (threadId: string): Promise<boolean> => {
    const requests = await threads.events.list({
      threadId,
      types: ["client/turn/requested"],
      limit: 2,
    });
    if (requests.length > 1) return false;
    const { environmentId } = await threads.get({ threadId });
    const [thread, tree, cascade, forks, workspaceUsers] = await Promise.all([
      threads.get({ threadId }),
      threads.experimental_listDescendants({
        threadIds: [threadId],
        includeArchived: true,
        includeHidden: true,
      }),
      threads.experimental_listCascade({
        threadIds: [threadId],
        action: "delete",
      }),
      threads.list({ sourceThreadId: threadId, includeHidden: true, limit: 1 }),
      environmentId === null
        ? []
        : threads.list({ environmentId, includeHidden: true, limit: 2 }),
    ]);
    const unused =
      isSettledWorker(thread) &&
      thread.activeBackgroundAgentCount === 0 &&
      thread.queuedMessageCount === 0 &&
      tree.threads.length === 1 &&
      tree.threads.every((entry) => entry.descendantIds.length === 0) &&
      cascade.threads.every((entry) => entry.cascadeThreadIds.length === 0) &&
      forks.length === 0 &&
      workspaceUsers.every((user) => user.id === threadId);
    if (!unused) return false;
    await threads.delete({ threadId, childThreadsConfirmed: false });
    return true;
  };

  const finish = async (threadId: string): Promise<void> => {
    const tryRemove = () => remove(threadId).catch(() => false);
    try {
      if (await tryRemove()) return;
      await threads.archive({ threadId }).catch(() => undefined);
      await threads.stop({ threadId }).catch(() => undefined);
      await tryRemove();
    } finally {
      inUse.delete(threadId);
    }
  };

  const pass = async (
    { since, backedUp }: CleanupState,
    signal: AbortSignal,
  ): Promise<PassResult> => {
    const total: PassResult = {
      deleted: 0,
      kept: 0,
      failed: 0,
      stopped: false,
    };
    const mayDelete = (thread: Listed) => backedUp || thread.createdAt >= since;
    let errorsInARow = 0;
    let attempts = 0;
    let archived = false;
    let offset = 0;
    while (!signal.aborted) {
      const page = await threads.list({
        originPluginId: bb.pluginId,
        includeHidden: true,
        archived,
        limit: PAGE,
        offset,
        signal,
      });
      const deletedBefore = total.deleted;
      for (const thread of page) {
        if (signal.aborted) return total;
        if (
          inUse.has(thread.id) ||
          !mayDelete(thread) ||
          !isSettledWorker(thread)
        ) {
          total.kept += 1;
          continue;
        }
        try {
          if (await remove(thread.id)) total.deleted += 1;
          else total.kept += 1;
          errorsInARow = 0;
        } catch {
          total.failed += 1;
          errorsInARow += 1;
          if (errorsInARow === MAX_ERRORS_IN_A_ROW)
            return { ...total, stopped: true };
        }
        attempts += 1;
        if (attempts % BATCH === 0) await sleep(BATCH_PAUSE_MS, signal);
      }
      offset += page.length - (total.deleted - deletedBefore);
      if (page.length === PAGE && page.some(mayDelete)) continue;
      if (archived) return total;
      archived = true;
      offset = 0;
    }
    return total;
  };

  const loadState = async (): Promise<CleanupState> => {
    const stored = cleanupStateSchema.safeParse(
      await bb.storage.kv.get(CLEANUP_KEY),
    );
    if (stored.success) return stored.data;
    const fresh = { since: Date.now(), backedUp: false };
    await bb.storage.kv.set(CLEANUP_KEY, fresh);
    return fresh;
  };

  const installJustFinished = async (signal: AbortSignal) => {
    const status = await bb.sdk.system
      .privateBuild({ signal })
      .catch(() => null);
    return status?.install?.phase === "done";
  };

  const start = async (signal: AbortSignal): Promise<void> => {
    let state = await loadState();
    const watchInstallUntil = Date.now() + INSTALL_WATCH_MS;
    let nextPassAt = 0;
    for (;;) {
      await sleep(CHECK_MS, signal);
      if (signal.aborted) return;
      if (
        !state.backedUp &&
        Date.now() < watchInstallUntil &&
        (await installJustFinished(signal))
      ) {
        state = { ...state, backedUp: true };
        await bb.storage.kv.set(CLEANUP_KEY, state);
        nextPassAt = 0;
      }
      if (Date.now() < nextPassAt) continue;
      try {
        const { deleted, kept, failed, stopped } = await pass(state, signal);
        if (deleted > 0 || failed > 0)
          bb.log.info(
            `deleted ${deleted} finished recap workers, kept ${kept}, failed ${failed}${stopped ? "; stopped after repeated errors" : ""}`,
          );
      } catch (error) {
        if (!signal.aborted)
          bb.log.warn(`recap worker cleanup failed: ${errorText(error)}`);
      }
      nextPassAt = Date.now() + PASS_EVERY_MS;
    }
  };

  return {
    hold(threadId: string) {
      inUse.add(threadId);
    },
    finish,
    pass,
    start,
  };
}
