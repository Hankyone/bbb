import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createConnection, migrate } from "../src/index.js";

const folder = join(dirname(fileURLToPath(import.meta.url)), "../drizzle");
const journalEntryCount = (
  JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as {
    entries: unknown[];
  }
).entries.length;
const legacyPrioritySql =
  "ALTER TABLE `projects` ADD `priority` integer DEFAULT 0 NOT NULL;";

function previousReleaseDatabase(lastMigrationIndex = 112) {
  const directory = mkdtempSync(join(tmpdir(), "bb-priority-upgrade-"));
  const journal: { entries: { idx: number; tag: string }[] } = JSON.parse(
    readFileSync(join(folder, "meta/_journal.json"), "utf8"),
  );
  journal.entries = journal.entries.filter(
    (entry) => entry.idx <= lastMigrationIndex,
  );
  mkdirSync(join(directory, "meta"));
  writeFileSync(join(directory, "meta/_journal.json"), JSON.stringify(journal));
  for (const entry of journal.entries)
    cpSync(
      join(folder, `${entry.tag}.sql`),
      join(directory, `${entry.tag}.sql`),
    );
  const db = createConnection(":memory:");
  db.$client.exec(
    "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY)",
  );
  drizzleMigrate(db, { migrationsFolder: directory });
  return db;
}

describe("0.43 private project priority upgrade", () => {
  it("adds current metadata after the installed private migration without losing priorities or threads", () => {
    const db = previousReleaseDatabase(118);
    try {
      db.$client.exec(
        "INSERT INTO projects (id, kind, name, sort_key, priority, created_at, updated_at) VALUES ('proj_upgrade', 'standard', 'Upgrade', 'a0', 3, 1, 1)",
      );
      const threadId = "thr_upgrade";
      db.$client
        .prepare(
          "INSERT INTO threads (id, project_id, provider_id, title, latest_attention_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(threadId, "proj_upgrade", "codex", "Keep this thread", 1, 1, 1);
      const appliedBefore = db.$client
        .prepare(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at",
        )
        .all();

      migrate(db);
      db.$client
        .prepare(
          "INSERT INTO thread_plugin_metadata (thread_id, plugin_id, metadata_json) VALUES (?, ?, ?)",
        )
        .run(threadId, "example", '{"status":"ready"}');
      migrate(db);

      expect(
        db.$client
          .prepare("SELECT priority FROM projects WHERE id = 'proj_upgrade'")
          .get(),
      ).toEqual({ priority: 3 });
      expect(
        db.$client
          .prepare("SELECT title FROM threads WHERE id = ?")
          .get(threadId),
      ).toEqual({ title: "Keep this thread" });
      expect(
        db.$client
          .prepare(
            "SELECT metadata_json FROM thread_plugin_metadata WHERE thread_id = ?",
          )
          .get(threadId),
      ).toEqual({ metadata_json: '{"status":"ready"}' });
      expect(
        db.$client
          .prepare(
            "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at",
          )
          .all(),
      ).toEqual([
        ...appliedBefore,
        ...Array.from(
          { length: journalEntryCount - appliedBefore.length },
          () => expect.any(Object),
        ),
      ]);
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.$client.close();
    }
  });

  it("applies every newer migration to a database installed from the 0.44 private release", () => {
    const db = previousReleaseDatabase(131);
    try {
      db.$client.exec(
        "INSERT INTO projects (id, kind, name, sort_key, priority, created_at, updated_at) VALUES ('proj_upgrade', 'standard', 'Upgrade', 'a0', 3, 1, 1)",
      );

      expect(() => migrate(db)).not.toThrow();

      expect(
        db.$client
          .prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations")
          .get(),
      ).toEqual({ count: journalEntryCount });
      expect(
        db.$client
          .prepare("SELECT priority FROM projects WHERE id = 'proj_upgrade'")
          .get(),
      ).toEqual({ priority: 3 });
      expect(
        db.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_source_installs'",
          )
          .get(),
      ).toEqual({ name: "plugin_source_installs" });
      expect(
        db.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE name = 'prompt_history_entries_created_idx'",
          )
          .get(),
      ).toEqual({ name: "prompt_history_entries_created_idx" });
    } finally {
      db.$client.close();
    }
  });

  it.each([false, true])(
    "upgrades 0.42.1 with private priorities=%s and can run again",
    (privateBuild) => {
      const db = previousReleaseDatabase();
      try {
        if (privateBuild) {
          db.$client.exec(legacyPrioritySql);
          db.$client
            .prepare(
              "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
            )
            .run(
              createHash("sha256").update(legacyPrioritySql).digest("hex"),
              1788472407825,
            );
        }
        db.$client.exec(
          "INSERT INTO projects (id, kind, name, sort_key, created_at, updated_at) VALUES ('proj_upgrade', 'standard', 'Upgrade', 'a0', 1, 1)",
        );
        if (privateBuild)
          db.$client.exec(
            "UPDATE projects SET priority = 3 WHERE id = 'proj_upgrade'",
          );
        migrate(db);
        migrate(db);
        expect(
          db.$client
            .prepare("SELECT priority FROM projects WHERE id = 'proj_upgrade'")
            .get(),
        ).toEqual({ priority: privateBuild ? 3 : 0 });
        expect(
          db.$client
            .prepare(
              "SELECT name FROM pragma_table_info('projects') WHERE name = '_bb_project_priority_pending'",
            )
            .get(),
        ).toBeUndefined();
        expect(
          db.$client
            .prepare(
              "SELECT name FROM sqlite_master WHERE name = 'ui_preferences'",
            )
            .get(),
        ).toEqual({ name: "ui_preferences" });
        expect(db.$client.pragma("foreign_key_check")).toEqual([]);
      } finally {
        db.$client.close();
      }
    },
  );
});
