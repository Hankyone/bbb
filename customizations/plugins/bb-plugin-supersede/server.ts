import { type BbPluginApi } from "@get-bb/plugin-sdk";
import { decideAdopt } from "./lib/adopt";
import { unarchivedDescendantIds, type ArchiveRow } from "./lib/archiveSubtree";
import { supersedeRpcContract } from "./lib/contract";
import {
  parsePending,
  SUPERSEDE_CHANNEL,
  type PendingAttach,
} from "./lib/pending";

const PENDING_KEY = "pending";
const ADOPTED_PREFIX = "adopted:";

type Adopted = {
  childThreadId: string;
  title: string;
};

export default function plugin(bb: BbPluginApi) {
  const adopted = new Map<string, Adopted>();

  const readPending = async (): Promise<PendingAttach | null> => {
    const pending = parsePending(await bb.storage.kv.get(PENDING_KEY));
    if (!pending) return null;
    try {
      const thread = await bb.sdk.threads.get({ threadId: pending.threadId });
      if (thread.parentThreadId) {
        await bb.storage.kv.delete(PENDING_KEY);
        bb.realtime.publish(SUPERSEDE_CHANNEL, { pending: null });
        return null;
      }
    } catch {
      return pending;
    }
    return pending;
  };

  const writePending = async (pending: PendingAttach | null) => {
    if (!pending) {
      await bb.storage.kv.delete(PENDING_KEY);
      bb.realtime.publish(SUPERSEDE_CHANNEL, { pending: null });
      return;
    }
    await bb.storage.kv.set(PENDING_KEY, pending);
    bb.realtime.publish(SUPERSEDE_CHANNEL, { pending });
  };

  const rememberAdopted = async (parentThreadId: string, row: Adopted) => {
    adopted.set(parentThreadId, row);
    await bb.storage.kv.set(`${ADOPTED_PREFIX}${parentThreadId}`, row);
  };

  const hydrateAdopted = async () => {
    const keys = await bb.storage.kv.list(ADOPTED_PREFIX);
    for (const key of keys) {
      const row = await bb.storage.kv.get<Adopted>(key);
      if (row?.childThreadId) {
        adopted.set(key.slice(ADOPTED_PREFIX.length), row);
      }
    }
  };

  void hydrateAdopted().catch((error) => {
    bb.log.error(`supersede hydrate failed: ${String(error)}`);
  });

  bb.agents.contributeInstructions(({ threadId }) => {
    const row = adopted.get(threadId);
    if (!row) return null;
    return [
      `This thread supersedes ${row.childThreadId} ("${row.title}").`,
      "That thread is now your child. Treat it as prior work you are taking over.",
      "Do not restart it from scratch unless asked.",
    ].join(" ");
  });

  bb.ui.registerMentionProvider({
    id: "child",
    label: "Thread to supersede",
    async search({ query }) {
      const pending = await readPending();
      const threads = await bb.sdk.threads.list({ limit: 40, includeHidden: false });
      const needle = query.trim().toLowerCase();
      return threads
        .filter((thread) => {
          const title = (thread.title ?? "").toLowerCase();
          return !needle || title.includes(needle) || thread.id.includes(needle);
        })
        .slice(0, 8)
        .map((thread) => ({
          id: thread.id,
          title: thread.title?.trim() || pending?.title || "Untitled thread",
          subtitle: thread.id,
          icon: "GitBranch",
        }));
    },
    async resolve(itemId) {
      const thread = await bb.sdk.threads.get({ threadId: itemId });
      const output = await bb.sdk.threads.output({ threadId: itemId });
      const title = thread.title?.trim() || "Untitled thread";
      const snippet = (output.output ?? "").trim().slice(0, 1200);
      return {
        context: [
          `Attached child thread ${itemId} ("${title}").`,
          "This is the work being superseded; it will sit under the new parent thread.",
          snippet ? `Latest output:\n${snippet}` : "No output yet.",
        ].join("\n"),
      };
    },
  });

  bb.events.on("thread.created", ({ thread }) => {
    void (async () => {
      const pending = await readPending();
      const decision = decideAdopt(pending, thread, Date.now());
      if (decision.action !== "adopt") {
        if (decision.reason === "stale") await writePending(null);
        return;
      }
      await rememberAdopted(thread.id, {
        childThreadId: decision.childThreadId,
        title: decision.title,
      });
      await bb.sdk.threads.update({
        threadId: decision.childThreadId,
        parentThreadId: thread.id,
      });
      await writePending(null);
      bb.log.info(
        `supersede ${decision.childThreadId} is now a child of ${thread.id}`,
      );
    })().catch((error) => {
      bb.log.error(`supersede adopt failed: ${String(error)}`);
    });
  });

  const asThreads = (value: unknown): ArchiveRow[] => {
    const object = value && typeof value === "object" ? value as Record<string, unknown> : null;
    const rows = Array.isArray(value)
      ? value
      : Array.isArray(object?.threads)
        ? object.threads
        : object?.thread
          ? [object.thread]
          : object?.id
            ? [object]
            : [];
    return rows.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const item = row as Record<string, unknown>;
      if (typeof item.id !== "string") return [];
      return [{
        id: item.id,
        parentThreadId: typeof item.parentThreadId === "string" ? item.parentThreadId : null,
        archivedAt: typeof item.archivedAt === "number" ? item.archivedAt : null,
      }];
    });
  };

  const cascading = new Set<string>();
  const archiveDescendants = async (parentThreadId: string) => {
    if (cascading.has(parentThreadId)) return;
    cascading.add(parentThreadId);
    try {
      let children = asThreads(await bb.sdk.threads.list({
        parentThreadId,
        includeHidden: true,
        limit: 200,
      }));
      if (children.length === 0) {
        const remembered = adopted.get(parentThreadId);
        if (remembered) {
          try {
            const result = await bb.sdk.threads.get({ threadId: remembered.childThreadId });
            children = asThreads([result]);
          } catch {
            children = [{
              id: remembered.childThreadId,
              parentThreadId,
              archivedAt: null,
            }];
          }
        }
      }
      for (const child of children) {
        if (child.archivedAt == null) {
          await bb.sdk.threads.archive({ threadId: child.id });
          continue;
        }
        await archiveDescendants(child.id);
      }
    } finally {
      cascading.delete(parentThreadId);
    }
  };

  bb.events.on("thread.archived", ({ thread }) => {
    void archiveDescendants(thread.id).catch((error) => {
      bb.log.error(`supersede archive subtree failed: ${String(error)}`);
    });
  });

  bb.rpc.register(supersedeRpcContract, {
    async attach({ threadId, title, projectId }) {
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.parentThreadId) {
        await writePending(null);
        return { ok: true, threadId, title };
      }
      const pending: PendingAttach = {
        threadId,
        title,
        projectId,
        attachedAt: Date.now(),
      };
      await writePending(pending);
      return { ok: true, threadId, title };
    },
    async status() {
      return { pending: await readPending() };
    },
    async cancel() {
      await writePending(null);
      return { ok: true };
    },
  });

  bb.log.info("supersede ready");
}
