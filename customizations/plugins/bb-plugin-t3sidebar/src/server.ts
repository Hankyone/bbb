import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { findProjectIconInFiles } from "./findProjectIcon";
import { createHostProjectFiles } from "./hostProjectFiles";
import {
  t3sidebarRpcContract,
  FROZEN_TITLES_CHANNEL,
  LIFECYCLE_CHANNEL,
} from "./contract";
import { createFrozenTitles, partitionFrozen } from "./frozenTitles";
import { createProjectIconService } from "./projectIconService";
import {
  createFoundProjectIcons,
  createProjectIconOverrides,
} from "./projectIconOverrides";
import {
  PROJECT_ICONS_CHANNEL,
  projectIconChoiceSchema,
  renderProjectIcon,
  type ProjectIconChoice,
} from "./projectIconChoice";
import {
  createSidebarPreferences,
  PREFERENCES_CHANNEL,
  sidebarPreferenceChangeSchema,
} from "./preferences";
import {
  RECENT_SETTLED_LIMIT,
  collectSettledSnapshots,
  snapshotFromThread,
  type SettledThreadSnapshot,
} from "./inbox";
import { retitleThreads } from "./retitle";
import {
  PROJECT_ICON_ROUTE,
  projectIconResponse,
  projectIconSrc,
} from "@bb-private/project-icon/projectIconDelivery";

export { t3sidebarRpcContract, LIFECYCLE_CHANNEL };

const migrations = [
  `CREATE TABLE IF NOT EXISTS thread_lifecycle (
     thread_id      TEXT PRIMARY KEY,
     settled_at     INTEGER,
     snoozed_until  INTEGER,
     snoozed_at     INTEGER
   )`,
  `ALTER TABLE thread_lifecycle ADD COLUMN snapshot TEXT`,
  `CREATE TABLE sidebar_preferences (id TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE project_icons (project_id TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE found_project_icons (source_key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE frozen_titles (thread_id TEXT PRIMARY KEY, frozen_at INTEGER NOT NULL)`,
];

export interface StoredLifecycleRow {
  threadId: string;
  settledAt: number | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  snapshot: SettledThreadSnapshot | null;
}

interface LifecycleDbRow {
  thread_id: string;
  settled_at: number | null;
  snoozed_until: number | null;
  snoozed_at: number | null;
  snapshot: string | null;
}

function parseSnapshot(raw: string | null): SettledThreadSnapshot | null {
  if (!raw) return null;
  try {
    return snapshotFromThread(JSON.parse(raw) as SettledThreadSnapshot);
  } catch {
    return null;
  }
}

export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  const projectIcons = createProjectIconService({
    listProjects: () => bb.sdk.projects.list({ includePersonal: true }),
    findIcon: ({ hostId, path }) =>
      findProjectIconInFiles(path, createHostProjectFiles(bb.sdk, hostId)),
    stored: createFoundProjectIcons(db),
    onIconChanged: () => bb.realtime.publish(PROJECT_ICONS_CHANNEL, {}),
  });
  const iconOverrides = createProjectIconOverrides(db);
  const renderedIcon = async (input: {
    projectId?: string;
    projectPath?: string;
  }) => {
    const choice = input.projectId ? iconOverrides.read(input.projectId) : null;
    return choice ? renderProjectIcon(choice) : projectIcons.getIcon(input);
  };
  bb.http.route("GET", PROJECT_ICON_ROUTE, async (context) => {
    const { dataUri } = await renderedIcon({
      projectId: context.req.query("projectId"),
    });
    return projectIconResponse(dataUri, context.req.query("v"));
  });
  const setProjectIcon = async (
    projectId: string,
    icon: ProjectIconChoice | null,
  ) => {
    await bb.sdk.projects.get({ projectId });
    const result = iconOverrides.write(projectId, icon);
    bb.realtime.publish(PROJECT_ICONS_CHANNEL, { projectId });
    return result;
  };
  const preferences = createSidebarPreferences(db);
  const setPreference = (input: Parameters<typeof preferences.update>[0]) => {
    const result = preferences.update(input);
    bb.realtime.publish(PREFERENCES_CHANNEL, { preferences: result });
    return result;
  };
  const moveThread = async (
    threadId: string,
    parentThreadId: string | null,
  ) => {
    if (parentThreadId === null) {
      await bb.sdk.threads.update({ threadId, parentThreadId: null });
    } else {
      const parent = await bb.sdk.threads.get({ threadId: parentThreadId });
      if (parent.archivedAt !== null)
        throw new Error(
          "Restore the parent thread before moving threads into it.",
        );
      await bb.sdk.threads.update({
        threadId,
        parentThreadId,
        sectionId: parent.sectionId,
      });
      await bb.sdk.threads.unpin({ threadId });
    }
    return { ok: true };
  };
  const frozenTitles = createFrozenTitles(db);
  const setTitleFrozen = (threadIds: readonly string[], frozen: boolean) => {
    for (const threadId of threadIds) frozenTitles.set(threadId, frozen);
    bb.realtime.publish(FROZEN_TITLES_CHANNEL, { threadIds, frozen });
    return { ok: true };
  };
  const retitle = async (threadIds: readonly string[]) => {
    const { retitle: open, skippedFrozen } = partitionFrozen(
      threadIds,
      new Set(frozenTitles.list()),
    );
    return {
      results: await retitleThreads(
        open,
        async (threadId) => (await bb.sdk.threads.retitle({ threadId })).title,
      ),
      skippedFrozen,
    };
  };
  bb.cli.register({
    name: "t3-sidebar",
    summary: "Manage T3 sidebar preferences, project icons, and thread nesting",
    commands: [
      {
        name: "icon",
        summary: "Read, set, or reset a project icon",
        usage: "bb t3-sidebar icon <project-id> [<choice-json>|reset]",
      },
      {
        name: "preferences",
        summary: "Read or update synced preferences",
        usage: "bb t3-sidebar preferences [<change-json>]",
      },
      {
        name: "move",
        summary: "Move a thread under a parent or back to the inbox",
        usage: "bb t3-sidebar move <thread-id> <parent-id|none>",
      },
      {
        name: "retitle",
        summary: "Rename threads from their conversations, in parallel",
        usage: "bb t3-sidebar retitle <thread-id>...",
      },
      {
        name: "freeze",
        summary: "Keep threads' titles; retitle skips them",
        usage: "bb t3-sidebar freeze [<thread-id>...]",
      },
      {
        name: "unfreeze",
        summary: "Let retitle rename threads again",
        usage: "bb t3-sidebar unfreeze <thread-id>...",
      },
    ],
    async run(argv) {
      const [command, first, second, ...extra] = argv;
      if (command === "icon" && first && extra.length === 0) {
        const result =
          second === undefined
            ? { icon: iconOverrides.read(first) }
            : await setProjectIcon(
                first,
                second === "reset"
                  ? null
                  : projectIconChoiceSchema.parse(JSON.parse(second)),
              );
        return { exitCode: 0, stdout: JSON.stringify(result) };
      }
      if (command === "preferences" && second === undefined) {
        const result =
          first === undefined
            ? preferences.read()
            : setPreference(
                sidebarPreferenceChangeSchema.parse(JSON.parse(first)),
              );
        return { exitCode: 0, stdout: JSON.stringify(result) };
      }
      if (command === "move" && first && second && extra.length === 0) {
        return {
          exitCode: 0,
          stdout: JSON.stringify(
            await moveThread(first, second === "none" ? null : second),
          ),
        };
      }
      if (command === "retitle" && first) {
        const result = await retitle(argv.slice(1));
        return {
          exitCode: result.results.some((row) => row.error !== null) ? 1 : 0,
          stdout: JSON.stringify(result),
        };
      }
      if (command === "freeze" && first === undefined) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ threadIds: frozenTitles.list() }),
        };
      }
      if ((command === "freeze" || command === "unfreeze") && first) {
        return {
          exitCode: 0,
          stdout: JSON.stringify(
            setTitleFrozen(argv.slice(1), command === "freeze"),
          ),
        };
      }
      return {
        exitCode: 1,
        stderr:
          "Use bb t3-sidebar preferences [<change-json>], bb t3-sidebar move <thread-id> <parent-id|none>, bb t3-sidebar retitle <thread-id>..., bb t3-sidebar freeze|unfreeze <thread-id>..., or bb t3-sidebar icon <project-id> [<choice-json>|reset].",
      };
    },
  });
  const snapshotColumn = (
    db.prepare("PRAGMA table_info(thread_lifecycle)").all() as {
      name: string;
    }[]
  ).some((column) => column.name === "snapshot");

  const warn = (message: string): void => {
    bb.log.warn(message);
  };

  const readAll = (): StoredLifecycleRow[] => {
    try {
      const sql = snapshotColumn
        ? `SELECT thread_id, settled_at, snoozed_until, snoozed_at, snapshot
             FROM thread_lifecycle`
        : `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                  NULL AS snapshot
             FROM thread_lifecycle`;
      return (db.prepare(sql).all() as LifecycleDbRow[]).map((row) => ({
        threadId: row.thread_id,
        settledAt: row.settled_at,
        snoozedUntil: row.snoozed_until,
        snoozedAt: row.snoozed_at,
        snapshot: parseSnapshot(row.snapshot),
      }));
    } catch (error) {
      warn(
        `t3sidebar: lifecycle read failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return [];
    }
  };

  const publicRows = (rows: StoredLifecycleRow[]) =>
    rows.map(({ snapshot: _snapshot, ...row }) => row);

  const write = (row: StoredLifecycleRow): void => {
    if (snapshotColumn) {
      db.prepare(
        `INSERT INTO thread_lifecycle
           (thread_id, settled_at, snoozed_until, snoozed_at, snapshot)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           settled_at = excluded.settled_at,
           snoozed_until = excluded.snoozed_until,
           snoozed_at = excluded.snoozed_at,
           snapshot = COALESCE(excluded.snapshot, thread_lifecycle.snapshot)`,
      ).run(
        row.threadId,
        row.settledAt,
        row.snoozedUntil,
        row.snoozedAt,
        row.snapshot ? JSON.stringify(row.snapshot) : null,
      );
    } else {
      db.prepare(
        `INSERT INTO thread_lifecycle
           (thread_id, settled_at, snoozed_until, snoozed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           settled_at = excluded.settled_at,
           snoozed_until = excluded.snoozed_until,
           snoozed_at = excluded.snoozed_at`,
      ).run(row.threadId, row.settledAt, row.snoozedUntil, row.snoozedAt);
    }
    bb.realtime.publish(LIFECYCLE_CHANNEL, { threadId: row.threadId });
  };

  const saveSnapshotQuietly = (
    threadId: string,
    snapshot: SettledThreadSnapshot,
    settledAt: number | null,
  ): void => {
    if (!snapshotColumn) return;
    try {
      db.prepare(
        `INSERT INTO thread_lifecycle
           (thread_id, settled_at, snoozed_until, snoozed_at, snapshot)
         VALUES (?, ?, NULL, NULL, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           snapshot = excluded.snapshot,
           settled_at = COALESCE(thread_lifecycle.settled_at, excluded.settled_at)`,
      ).run(threadId, settledAt, JSON.stringify(snapshot));
    } catch (error) {
      warn(
        `t3sidebar: could not persist snapshot ${threadId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const clear = (threadId: string): void => {
    db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`).run(
      threadId,
    );
    bb.realtime.publish(LIFECYCLE_CHANNEL, { threadId });
  };

  const archiveThread = async (threadId: string): Promise<void> => {
    try {
      await bb.sdk.threads.archive({ threadId });
    } catch {}
  };

  const unarchiveThread = async (threadId: string): Promise<void> => {
    try {
      await bb.sdk.threads.unarchive({ threadId });
    } catch {}
  };

  const openThreadInFinder = async (
    threadId: string,
  ): Promise<{ ok: boolean; error: string | null }> => {
    let terminalId: string | null = null;
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (!thread.environmentId) {
        return { ok: false, error: "This thread doesn't have a workspace." };
      }

      const environment = await bb.sdk.environments.get({
        environmentId: thread.environmentId,
      });
      if (!environment.path || environment.status === "destroyed") {
        return { ok: false, error: "This workspace is no longer available." };
      }

      let terminal = await bb.sdk.terminals.create({
        scope: { kind: "environment", environmentId: environment.id },
        cols: 80,
        rows: 24,
        title: "Open in Finder",
        start: { mode: "command", command: "open ." },
      });
      terminalId = terminal.id;

      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (terminal.status === "exited") {
          return terminal.exitCode === 0
            ? { ok: true, error: null }
            : { ok: false, error: "Finder couldn't open this workspace." };
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        terminal = await bb.sdk.terminals.get({ terminalId });
      }

      return { ok: false, error: "Finder took too long to respond." };
    } catch (error) {
      bb.log.warn(
        `t3sidebar: Finder open failed for ${threadId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { ok: false, error: "Finder couldn't open this workspace." };
    } finally {
      if (terminalId) {
        try {
          await bb.sdk.terminals.close({ terminalId, mode: "force" });
        } catch {}
      }
    }
  };

  const snapshotThread = async (
    threadId: string,
  ): Promise<SettledThreadSnapshot | null> => {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return snapshotFromThread(thread);
    } catch (error) {
      bb.log.warn(
        `t3sidebar: could not snapshot ${threadId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  };

  bb.rpc.register(t3sidebarRpcContract, {
    getProjectIconChoice: async ({ projectId }) => ({
      icon: iconOverrides.read(projectId),
    }),
    setProjectIcon: ({ projectId, icon }) => setProjectIcon(projectId, icon),
    getPreferences: async () => preferences.read(),
    setPreference: async (input) => setPreference(input),
    moveThread: async ({ threadId, parentThreadId }) =>
      moveThread(threadId, parentThreadId),
    async listLifecycle() {
      let listed: SettledThreadSnapshot[] = [];
      try {
        const threads = await bb.sdk.threads.list({
          archived: true,
          limit: RECENT_SETTLED_LIMIT,
        });
        for (const thread of Array.isArray(threads) ? threads : []) {
          const snapshot = snapshotFromThread(thread);
          if (!snapshot) continue;
          listed.push(snapshot);
          saveSnapshotQuietly(
            thread.id,
            snapshot,
            thread.archivedAt ?? Date.now(),
          );
        }
      } catch (error) {
        warn(
          `t3sidebar: archived-thread list failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      const rows = readAll();
      return {
        rows: publicRows(rows),
        settledThreads: collectSettledSnapshots(listed, rows),
      };
    },
    async settle({ threadId }) {
      const snapshot = await snapshotThread(threadId);
      write({
        threadId,
        settledAt: Date.now(),
        snoozedUntil: null,
        snoozedAt: null,
        snapshot,
      });
      await archiveThread(threadId);
      return { ok: true };
    },
    async unsettle({ threadId }) {
      clear(threadId);
      await unarchiveThread(threadId);
      return { ok: true };
    },
    async snooze({ threadId, snoozedUntil }) {
      const now = Date.now();
      write({
        threadId,
        settledAt: null,
        snoozedUntil,
        snoozedAt: now,
        snapshot: null,
      });
      return { ok: true };
    },
    async unsnooze({ threadId }) {
      clear(threadId);
      return { ok: true };
    },
    async openThreadInFinder({ threadId }) {
      return openThreadInFinder(threadId);
    },
    retitleThreads: ({ threadIds }) => retitle(threadIds),
    listFrozenTitles: async () => ({ threadIds: frozenTitles.list() }),
    setTitleFrozen: async ({ threadId, frozen }) =>
      setTitleFrozen([threadId], frozen),
    getProjectIcon: (input) => renderedIcon(input),
    async getProjectIcons({ projectIds }) {
      return {
        icons: await Promise.all(
          projectIds.map(async (projectId) => {
            try {
              const { dataUri } = await renderedIcon({ projectId });
              return {
                projectId,
                src: projectIconSrc(bb.pluginId, projectId, dataUri),
                unavailable: false,
              };
            } catch {
              return { projectId, src: null, unavailable: true };
            }
          }),
        ),
      };
    },
    async listProjectIcons() {
      return { projects: await projectIcons.listMetadata() };
    },
  });

  bb.events.on("thread.archived", ({ thread }) => {
    const snapshot = snapshotFromThread(thread);
    if (snapshot) {
      saveSnapshotQuietly(thread.id, snapshot, thread.archivedAt ?? Date.now());
    }
    bb.realtime.publish(LIFECYCLE_CHANNEL, { threadId: thread.id });
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    clear(thread.id);
  });
}
