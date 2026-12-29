import { readMigrationFiles } from "drizzle-orm/migrator";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createConnection, migrate } from "../src/index.js";

it("upgrades the private 0.43.1 ledger without losing priorities, metadata, or encrypted environment values", () => {
  const db = createConnection(":memory:");
  try {
    const migrations = readMigrationFiles({
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    });
    const upgradeIndex = migrations.findIndex((migration) =>
      migration.sql.some((statement) =>
        statement.includes("CREATE TABLE `environment_variables`"),
      ),
    );
    expect(upgradeIndex).toBe(120);
    db.$client.pragma("foreign_keys = OFF");
    db.$client.exec(`
      CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC);
      CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY);
    `);
    for (const migration of migrations.slice(0, upgradeIndex)) {
      for (const statement of migration.sql) db.$client.exec(statement);
      db.$client
        .prepare(
          "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
        )
        .run(migration.hash, migration.folderMillis);
    }
    db.$client.pragma("foreign_keys = ON");
    db.$client.exec(`
      INSERT INTO projects (id, name, priority, created_at, updated_at)
      VALUES ('upgrade-project', 'Private project', 2, 1, 1);
      INSERT INTO threads (id, project_id, provider_id, latest_attention_at, created_at, updated_at)
      VALUES ('upgrade-thread', 'upgrade-project', 'codex', 1, 1, 1);
      INSERT INTO thread_plugin_metadata (thread_id, plugin_id, metadata_json)
      VALUES ('upgrade-thread', 'private', '{"preserved":true}');
      INSERT INTO app_settings_values (key, value, updated_at) VALUES
      ('machineEnvironment:UPGRADE_TEST', '{"name":"UPGRADE_TEST","ciphertext":"synthetic-encrypted-value","version":1,"note":"fixture"}', 42),
      ('upgrade-unrelated', 'true', 43);
    `);
    const priorLedger = db.$client
      .prepare("SELECT * FROM __drizzle_migrations ORDER BY id")
      .all();
    migrate(db);
    migrate(db);
    expect(
      db.$client
        .prepare("SELECT * FROM __drizzle_migrations ORDER BY id")
        .all()
        .slice(0, upgradeIndex),
    ).toEqual(priorLedger);
    expect(
      db.$client
        .prepare("SELECT priority FROM projects WHERE id = 'upgrade-project'")
        .get(),
    ).toEqual({ priority: 2 });
    expect(
      db.$client
        .prepare(
          "SELECT id, lifecycle_owner_thread_id, storage_deleted_at FROM threads WHERE id = 'upgrade-thread'",
        )
        .get(),
    ).toEqual({
      id: "upgrade-thread",
      lifecycle_owner_thread_id: null,
      storage_deleted_at: null,
    });
    expect(
      db.$client
        .prepare(
          "SELECT metadata_json FROM thread_plugin_metadata WHERE thread_id = 'upgrade-thread'",
        )
        .get(),
    ).toEqual({ metadata_json: '{"preserved":true}' });
    expect(
      db.$client
        .prepare(
          "SELECT project_id, name, ciphertext, encryption_version, note, updated_at FROM environment_variables",
        )
        .all(),
    ).toEqual([
      {
        project_id: null,
        name: "UPGRADE_TEST",
        ciphertext: "synthetic-encrypted-value",
        encryption_version: 1,
        note: "fixture",
        updated_at: 42,
      },
    ]);
    expect(
      db.$client
        .prepare(
          "SELECT key FROM app_settings_values WHERE key LIKE 'machineEnvironment:%'",
        )
        .all(),
    ).toEqual([]);
    expect(
      db.$client
        .prepare(
          "SELECT value FROM app_settings_values WHERE key = 'upgrade-unrelated'",
        )
        .get(),
    ).toEqual({ value: "true" });
    for (const table of [
      "provider_model_catalogs",
      "project_attachments",
      "project_attachment_threads",
      "project_attachment_backfills",
      "thread_pruning_cursors",
    ])
      expect(
        db.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
          )
          .get(table),
      ).toEqual({ name: table });
    expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    expect(db.$client.pragma("integrity_check")).toEqual([
      { integrity_check: "ok" },
    ]);
  } finally {
    db.$client.close();
  }
});
