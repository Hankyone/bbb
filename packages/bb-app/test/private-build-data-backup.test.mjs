import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

const script = resolve(
  import.meta.dirname,
  "../../../customizations/scripts/windows/data-backup.mjs",
);
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});

function command(name, dataDir, backup, ...rest) {
  return [
    "--disable-warning=ExperimentalWarning",
    script,
    name,
    "--data-dir",
    dataDir,
    "--backup",
    backup,
    ...rest,
  ];
}

function run(...args) {
  const result = spawnSync(process.execPath, command(...args), {
    encoding: "utf8",
    windowsHide: true,
  });
  return { ok: result.status === 0, text: result.stdout + result.stderr };
}

function snapshot(root) {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => !path.endsWith(".checksums.json"))
      .sort()
      .map((path) => [
        relative(root, path),
        createHash("sha256").update(readFileSync(path)).digest("hex"),
      ]),
  );
}

function withDatabase(dataDir, work) {
  const database = new Database(join(dataDir, "bb.db"));
  database.pragma("journal_mode = wal");
  work(database);
  database.close();
  writeFileSync(join(dataDir, "bb.db-wal"), "log left by a stopped server");
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "bb-data-backup-"));
  roots.push(root);
  const dataDir = join(root, "data");
  for (const dir of ["attachments/old", "plugins/one", "plugins/two"]) {
    mkdirSync(join(dataDir, dir), { recursive: true });
  }
  withDatabase(dataDir, (database) => {
    database.exec("CREATE TABLE log (id INTEGER PRIMARY KEY, body BLOB)");
    database.exec(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 24000) INSERT INTO log (body) SELECT randomblob(1000) FROM n",
    );
  });
  writeFileSync(join(dataDir, "config.json"), "before");
  writeFileSync(join(dataDir, "attachments/old/removed.txt"), "before");
  writeFileSync(join(dataDir, "plugins/one/state.json"), "before");
  writeFileSync(join(dataDir, "plugins/two/state.json"), "untouched");
  return { root, dataDir, backup: join(root, "recovery") };
}

function change(dataDir) {
  withDatabase(dataDir, (database) => {
    database.exec("UPDATE log SET body = randomblob(1000) WHERE id % 40 = 0");
    database.exec("DELETE FROM log WHERE id > 23000");
  });
  writeFileSync(join(dataDir, "config.json"), "after");
  writeFileSync(join(dataDir, "plugins/one/state.json"), "after");
  writeFileSync(join(dataDir, "plugins/one/added.json"), "after");
  rmSync(join(dataDir, "attachments/old"), { recursive: true });
}

function vacuum(dataDir) {
  change(dataDir);
  withDatabase(dataDir, (database) => {
    database.exec("DELETE FROM log WHERE id % 3 = 0");
    database.exec("VACUUM");
  });
}

describe("server install recovery point", { timeout: 120_000 }, () => {
  it.each([
    ["an update in place", change],
    ["a new copy after a VACUUM", vacuum],
  ])("survives being killed at any point of %s", async (_name, alter) => {
    const f = fixture();
    expect(run("save", f.dataDir, f.backup, "--stopped").ok).toBe(true);
    const before = snapshot(f.dataDir);
    const original = join(f.root, "original");
    cpSync(f.backup, original, { recursive: true });
    alter(f.dataDir);
    const after = snapshot(f.dataDir);

    const began = performance.now();
    expect(run("save", f.dataDir, f.backup, "--stopped").ok).toBe(true);
    const duration = performance.now() - began;

    const outcomes = new Set();
    const attempts = 24;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      rmSync(f.backup, { recursive: true, force: true });
      cpSync(original, f.backup, { recursive: true });
      const child = spawn(
        process.execPath,
        command("save", f.dataDir, f.backup, "--stopped"),
        { stdio: "ignore", windowsHide: true },
      );
      const exit = once(child, "exit");
      const killAt = sleep((duration * attempt) / (attempts - 4));
      await (attempt === attempts - 1 ? exit : Promise.race([exit, killAt]));
      child.kill("SIGKILL");
      await exit;

      const target = join(f.root, `restored-${attempt}`);
      mkdirSync(target);
      const restored = run("restore", target, f.backup, "--aside", "unused");
      expect(restored.ok, restored.text).toBe(true);
      const state = snapshot(target);
      const outcome = state["config.json"] === before["config.json"];
      expect(state).toEqual(outcome ? before : after);
      expect(readdirSync(f.backup)).not.toContain(".journal");
      expect(existsSync(`${f.backup}-next`)).toBe(false);
      outcomes.add(outcome);
      rmSync(target, { recursive: true });
    }
    expect([...outcomes].sort()).toEqual([false, true]);
  });

  it("writes only changed pages, and a whole copy when most of them changed", () => {
    const f = fixture();
    const written = () => {
      const { ok, text } = run("save", f.dataDir, f.backup, "--stopped");
      expect(ok, text).toBe(true);
      return Number(/(\d+) MB written/u.exec(text)?.[1]);
    };
    expect(written()).toBeGreaterThan(20);
    expect(written()).toBe(0);
    withDatabase(f.dataDir, (database) => {
      database.exec("UPDATE log SET body = randomblob(1000) WHERE id < 200");
    });
    expect(written()).toBeLessThan(2);
    vacuum(f.dataDir);
    const size = readFileSync(join(f.dataDir, "bb.db")).length / 1024 / 1024;
    expect(written()).toBeLessThan(size + 2);
  });

  it("notices changed files and saved copies that someone touched", () => {
    const f = fixture();
    const save = () => {
      const saved = run("save", f.dataDir, f.backup, "--stopped");
      expect(saved.ok, saved.text).toBe(true);
      expect(snapshot(f.backup)).toEqual(snapshot(f.dataDir));
    };
    save();
    const untouched = join(f.backup, "plugins/two/state.json");
    const { ctimeNs } = statSync(untouched, { bigint: true });
    const state = join(f.dataDir, "plugins/one/state.json");
    const { atime, mtime } = statSync(state);
    writeFileSync(state, "BEFORE");
    utimesSync(state, atime, mtime);
    writeFileSync(join(f.backup, "config.json"), "damage");
    save();
    expect(statSync(untouched, { bigint: true }).ctimeNs).toBe(ctimeNs);
    save();
  });

  it("refuses to restore a damaged copy, and the next save repairs it", () => {
    const f = fixture();
    expect(run("save", f.dataDir, f.backup, "--stopped").ok).toBe(true);
    const saved = snapshot(f.dataDir);
    const fd = openSync(join(f.backup, "bb.db"), "r+");
    writeSync(fd, "damage", 5_000_000);
    closeSync(fd);

    writeFileSync(join(f.dataDir, "config.json"), "failed version");
    const live = snapshot(f.dataDir);
    const aside = join(f.root, "aside");
    const refused = run("restore", f.dataDir, f.backup, "--aside", aside);
    expect(refused.ok).toBe(false);
    expect(refused.text).toMatch(/is damaged/u);
    expect(snapshot(f.dataDir)).toEqual(live);

    writeFileSync(join(f.dataDir, "config.json"), "before");
    expect(run("save", f.dataDir, f.backup, "--stopped").ok).toBe(true);
    change(f.dataDir);
    expect(run("restore", f.dataDir, f.backup, "--aside", aside).ok).toBe(true);
    expect(snapshot(f.dataDir)).toEqual(saved);
    expect(readFileSync(join(aside, "plugins/one/added.json"), "utf8")).toBe(
      "after",
    );
  });
});
