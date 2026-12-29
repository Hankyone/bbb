import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

export const PREPARED_VERSION = 5;

export const DISABLED_PLUGIN_IDS = [
  "account-pool",
  "always-on",
  "automations",
  "bb--github-star",
  "bb--mcp",
  "bb--mcp-gateway",
  "bb--provider-usage",
  "bb--server-switcher",
  "bb--storage-retention",
  "bb--tailscale",
  "bb-account",
  "bb-ai",
  "bb-recap",
  "claude-theme",
  "codex-browser",
  "concurrency-limit",
  "config-sync",
  "connect",
  "keep-awake",
  "ocean-dark",
  "openrouter",
  "orchestra",
  "provider-retry",
  "push-notifications",
  "scheduled-send",
  "secrets",
  "turn-recovery",
  "usage",
];

const SECRET_TABLES = [
  "access_credentials",
  "apikey",
  "environment_variables",
  "host_server_access_grants",
  "plugin_schedules",
  "queued_thread_messages",
];

const FORCED_SETTINGS = {
  localNetworkEnabled: false,
  resumeThreadsAfterRestart: false,
  telemetryEnabled: false,
};

const REMOVED_SETTINGS = [
  "aiServiceSelections",
  "machineServerUrl",
  "serverAccessOrigins",
];

const SWEEP_THREADS = 60;
const LIVE_TURN_THREAD_SIZE = 0.9;

export const THREAD_SIZES = [
  ["small", 0.5],
  ["medium", 0.9],
  ["large", 0.99],
  ["veryLarge", 1],
];

export function openDatabase(checkout, path) {
  const require = createRequire(join(checkout, "packages/db/package.json"));
  const Database = require("better-sqlite3");
  return new Database(path);
}

function sortBySize(rows) {
  if (rows.length === 0) throw new Error("the database has no threads to open");
  return [...rows].sort(
    (left, right) =>
      left.events - right.events || (left.id < right.id ? -1 : 1),
  );
}

export function pickSweepThreads(rows, count = SWEEP_THREADS) {
  const sorted = sortBySize(rows);
  const step = Math.max(1, sorted.length / count);
  const picked = [];
  for (let at = step / 2; at < sorted.length; at += step) {
    picked.push(sorted[Math.floor(at)]);
  }
  return picked;
}

export function pickThreadsBySize(rows, sizes = THREAD_SIZES) {
  const sorted = sortBySize(rows);
  return Object.fromEntries(
    sizes.map(([name, quantile]) => [
      name,
      sorted[Math.floor((sorted.length - 1) * quantile)],
    ]),
  );
}

export function scrubDatabase(db, now) {
  const tables = new Set(
    db
      .prepare("select name from sqlite_master where type = 'table'")
      .all()
      .map((row) => row.name),
  );
  const disabled = DISABLED_PLUGIN_IDS;
  const marks = disabled.map(() => "?").join(",");
  db.pragma("foreign_keys = OFF");
  db.transaction(() => {
    db.prepare(`update plugins set enabled = 0 where id in (${marks})`).run(
      ...disabled,
    );
    const choose = db.prepare(
      `insert into user_plugin_choices (plugin_id, removed_at, enabled, updated_at)
       values (?, null, 0, ?)
       on conflict (plugin_id) do update set enabled = 0, updated_at = excluded.updated_at`,
    );
    for (const id of disabled) choose.run(id, now);
    for (const table of ["plugin_kv", "plugin_settings"]) {
      db.prepare(`delete from ${table} where plugin_id in (${marks})`).run(
        ...disabled,
      );
    }
    for (const table of SECRET_TABLES) {
      if (tables.has(table)) db.prepare(`delete from ${table}`).run();
    }
    db.prepare(
      `update host_daemon_sessions
          set status = 'closed', closed_at = ?, close_reason = 'benchmark copy'
        where status <> 'closed'`,
    ).run(now);
    db.prepare(
      "update threads set status = 'idle' where status in ('active', 'starting')",
    ).run();
    const force = db.prepare(
      `insert into app_settings_values (key, value, updated_at) values (?, ?, ?)
       on conflict (key) do update set value = excluded.value`,
    );
    for (const [key, value] of Object.entries(FORCED_SETTINGS)) {
      force.run(key, JSON.stringify(value), now);
    }
    const removeSetting = db.prepare(
      "delete from app_settings_values where key = ?",
    );
    for (const key of REMOVED_SETTINGS) removeSetting.run(key);
    db.prepare(
      "delete from system_experiments where key = 'serverRoutes'",
    ).run();
  })();
}

export function markArchivedThreadsCompacted(db, now) {
  const supported = db
    .prepare("select 1 from sqlite_master where name = 'thread_compactions'")
    .get();
  if (supported === undefined) return null;
  const finished = db
    .prepare("select count(*) as threads from thread_compactions")
    .get().threads;
  db.prepare(
    `insert into thread_compactions (thread_id, compacted_at)
     select id, ? from threads where archived_at is not null
     on conflict (thread_id) do update set compacted_at = excluded.compacted_at`,
  ).run(now);
  return finished;
}

export function readDatabaseSize(db) {
  const pragma = (name) => db.pragma(name, { simple: true });
  const page = pragma("page_size");
  return {
    bytes: pragma("page_count") * page,
    freeBytes: pragma("freelist_count") * page,
  };
}

export function readThreadPicks(db) {
  const rows = db
    .prepare(
      `select t.id as id, count(*) as events, h.id as hostId,
              t.archived_at is null as listed
         from events e join threads t on t.id = e.thread_id
         join projects p on p.id = t.project_id
         left join environments v on v.id = t.environment_id
         left join hosts h on h.id = v.host_id and h.destroyed_at is null
        where t.deleted_at is null and t.storage_deleted_at is null
          and t.visibility = 'visible'
        group by t.id`,
    )
    .all();
  const pickLive = (candidates) => {
    const { id, hostId, events } = pickThreadsBySize(
      candidates.filter((row) => row.hostId !== null),
      [["thread", LIVE_TURN_THREAD_SIZE]],
    ).thread;
    return { threadId: id, hostId, events };
  };
  return {
    threads: pickThreadsBySize(rows),
    sweepThreads: pickSweepThreads(rows),
    stream: pickLive(rows),
    listedStream: pickLive(rows.filter((row) => row.listed === 1)),
  };
}

export function relocatePlugins(db, checkout) {
  const customPlugins = resolve(checkout, "customizations/plugins");
  const builtinPlugins = resolve(
    checkout,
    "packages/bb-app/server/dist/builtin-plugins",
  );
  const move = db.prepare(
    "update plugins set root_dir = ?, source_path = ? where id = ?",
  );
  const moveBuiltin = db.prepare(
    "update plugins set root_dir = ? where id = ?",
  );
  const disable = db.prepare("update plugins set enabled = 0 where id = ?");
  for (const row of db
    .prepare("select id, source_kind, root_dir from plugins")
    .all()) {
    const name = row.root_dir.replaceAll("\\", "/").split("/").at(-1);
    const builtin = row.source_kind === "builtin";
    const root = join(builtin ? builtinPlugins : customPlugins, name);
    if (!existsSync(join(root, "package.json"))) disable.run(row.id);
    else if (builtin) moveBuiltin.run(root, row.id);
    else move.run(root, root, row.id);
  }
}
