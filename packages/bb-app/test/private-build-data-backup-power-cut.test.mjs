import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ recorder: null }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal();
  const replaced = {
    openSync(path, flags) {
      const existed = fs.existsSync(path);
      const fd = fs.openSync(path, flags);
      disk.recorder?.opened(fd, path, flags, existed);
      return fd;
    },
    writeSync(fd, bytes, start, length, position) {
      disk.recorder?.wrote(fd, bytes.subarray(start, start + length), position);
      return fs.writeSync(fd, bytes, start, length, position);
    },
    ftruncateSync(fd, size) {
      fs.ftruncateSync(fd, size);
      disk.recorder?.truncated(fd, size);
    },
    fsyncSync(fd) {
      disk.recorder?.synced(fd);
    },
    mkdirSync(path) {
      fs.mkdirSync(path);
      disk.recorder?.named({ type: "mkdir", path });
    },
    renameSync(from, to) {
      fs.renameSync(from, to);
      disk.recorder?.renamed(from, to);
    },
    linkSync(from, to) {
      fs.linkSync(from, to);
      disk.recorder?.linked(from, to);
    },
    rmdirSync(path) {
      fs.rmdirSync(path);
      disk.recorder?.named({ type: "rmdir", path });
    },
    rmSync(path, options) {
      disk.recorder?.removed(path);
      fs.rmSync(path, options);
    },
  };
  return { ...fs, ...replaced, default: { ...fs, ...replaced } };
});

const fs = createRequire(import.meta.url)("node:fs");
const { restore, settle, startSave } =
  await import("../../../customizations/scripts/windows/data-backup.mjs");

const SECTOR = 512;
const work = fs.mkdtempSync(join(tmpdir(), "bb-power-cut-"));
const databases = [];
let folders = 0;

afterAll(() => {
  for (const database of databases) database.close();
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10 });
});

function newFolder() {
  folders += 1;
  const path = join(work, String(folders));
  fs.mkdirSync(path);
  return path;
}

function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function readTree(root) {
  const files = new Map();
  const folders = new Set();
  for (const entry of fs.readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name).slice(root.length + 1);
    if (entry.isDirectory()) folders.add(path);
    else files.set(path, fs.readFileSync(join(root, path)));
  }
  return { files, folders };
}

function hashes(root) {
  return Object.fromEntries(
    [...readTree(root).files]
      .map(([path, bytes]) => [
        path,
        createHash("sha256").update(bytes).digest("hex"),
      ])
      .sort(),
  );
}

class Recorder {
  constructor(root, { ignoreSyncs = false } = {}) {
    this.root = root;
    this.ignoreSyncs = ignoreSyncs;
    this.start = readTree(root);
    this.operations = [];
    this.handles = new Map();
    this.names = new Map([...this.start.files.keys()].map((it) => [it, it]));
    this.created = 0;
  }

  local(path) {
    if (path === this.root) return "";
    return path.startsWith(this.root + sep)
      ? path.slice(this.root.length + 1)
      : null;
  }

  opened(fd, path, flags, existed) {
    this.handles.delete(fd);
    const local = this.local(path);
    if (local === null) return;
    if (fs.fstatSync(fd).isDirectory()) {
      this.handles.set(fd, { folder: local });
      return;
    }
    if (!existed) {
      this.created += 1;
      this.names.set(local, `new-${this.created}`);
      const file = this.names.get(local);
      this.operations.push({ type: "create", path: local, file });
    } else if (flags.startsWith("w")) {
      const file = this.names.get(local);
      this.operations.push({ type: "truncate", file, size: 0 });
    }
    this.handles.set(fd, { file: this.names.get(local) });
  }

  wrote(fd, bytes, position) {
    const file = this.handles.get(fd)?.file;
    if (file === undefined) return;
    this.operations.push({
      type: "write",
      file,
      position,
      bytes: Buffer.from(bytes),
    });
  }

  truncated(fd, size) {
    const file = this.handles.get(fd)?.file;
    if (file !== undefined)
      this.operations.push({ type: "truncate", file, size });
  }

  synced(fd) {
    const handle = this.handles.get(fd);
    if (handle && !this.ignoreSyncs)
      this.operations.push({ type: "sync", ...handle });
  }

  named(operation) {
    const path = this.local(operation.path);
    if (path !== null) this.operations.push({ ...operation, path });
  }

  linked(from, to) {
    const file = this.names.get(this.local(from));
    this.names.set(this.local(to), file);
    this.operations.push({ type: "link", file, path: this.local(to) });
  }

  renamed(from, to) {
    const [source, path] = [this.local(from), this.local(to)];
    if (source === null || path === null) return;
    const file = this.names.get(source);
    movePaths(this.names, source, path);
    this.operations.push({ type: "rename", source, path, file });
  }

  removed(root) {
    const local = this.local(root);
    if (local === null || !fs.existsSync(root)) return;
    if (fs.statSync(root).isDirectory()) {
      for (const name of fs.readdirSync(root)) this.removed(join(root, name));
      this.operations.push({ type: "rmdir", path: local });
    } else {
      this.names.delete(local);
      this.operations.push({ type: "unlink", path: local });
    }
  }
}

function movePaths(names, from, to) {
  for (const [name, value] of [...names]) {
    if (name !== from && !name.startsWith(from + sep)) continue;
    names.delete(name);
    names.set(to + name.slice(from.length), value);
  }
}

function survivors({ operations }, end, keepData, keepName) {
  const durable = new Set();
  const flushed = new Set();
  for (let index = end - 1; index >= 0; index -= 1) {
    const it = operations[index];
    if (it.type === "sync") {
      flushed.add(it.file === undefined ? `folder:${it.folder}` : it.file);
    } else if (it.type === "write" || it.type === "truncate") {
      if (flushed.has(it.file)) durable.add(it);
    } else {
      const folder = dirname(it.path) === "." ? "" : dirname(it.path);
      if (flushed.has(`folder:${folder}`)) durable.add(it);
    }
  }
  return operations.slice(0, end).flatMap((it) => {
    if (it.type === "sync") return [];
    if (durable.has(it)) return [it];
    if (it.type !== "write") {
      const keep = it.type === "truncate" ? keepData() : keepName();
      return keep ? [it] : [];
    }
    const sectors = [];
    for (let at = 0; at < it.bytes.length; at += SECTOR) {
      if (!keepData()) continue;
      const bytes = it.bytes.subarray(at, at + SECTOR);
      sectors.push({ ...it, position: it.position + at, bytes });
    }
    return sectors;
  });
}

function diskAfter(recorder, operations) {
  const contents = new Map(
    [...recorder.start.files].map(([path, bytes]) => [path, bytes]),
  );
  const names = new Map([...contents.keys()].map((path) => [path, path]));
  const folders = new Map([...recorder.start.folders].map((it) => [it, true]));
  const contentOf = (file) => contents.get(file) ?? Buffer.alloc(0);
  const inFolder = (path) =>
    dirname(path) === "." || folders.has(dirname(path));
  const childOf = (path) =>
    [...names.keys(), ...folders.keys()].some((it) =>
      it.startsWith(path + sep),
    );
  for (const it of operations) {
    if (it.type === "write") {
      const old = contentOf(it.file);
      const next = Buffer.alloc(
        Math.max(old.length, it.position + it.bytes.length),
      );
      old.copy(next);
      it.bytes.copy(next, it.position);
      contents.set(it.file, next);
    } else if (it.type === "truncate") {
      const next = Buffer.alloc(it.size);
      contentOf(it.file).copy(next);
      contents.set(it.file, next);
    } else if (it.type === "create" || it.type === "link") {
      if (inFolder(it.path) && !folders.has(it.path))
        names.set(it.path, it.file);
    } else if (it.type === "mkdir") {
      if (inFolder(it.path) && !names.has(it.path)) folders.set(it.path, true);
    } else if (it.type === "unlink") {
      names.delete(it.path);
    } else if (it.type === "rmdir") {
      if (!childOf(it.path)) folders.delete(it.path);
    } else if (inFolder(it.path) && !folders.has(it.path)) {
      if (it.file === undefined) {
        movePaths(names, it.source, it.path);
        movePaths(folders, it.source, it.path);
      } else {
        if (names.get(it.source) === it.file) names.delete(it.source);
        names.set(it.path, it.file);
      }
    }
  }
  return {
    folders: [...folders.keys()].sort(),
    files: [...names].sort().map(([path, file]) => [path, contentOf(file)]),
  };
}

function writeDisk({ folders, files }) {
  const root = newFolder();
  for (const path of folders) fs.mkdirSync(join(root, path));
  for (const [path, bytes] of files) fs.writeFileSync(join(root, path), bytes);
  return root;
}

function cutsOf(recorder, seed) {
  const random = randomFrom(seed);
  const all = () => true;
  const none = () => false;
  const some = () => random() < 0.5;
  const few = () => random() < 0.1;
  const most = () => random() < 0.9;
  const { operations } = recorder;
  const ends = operations.flatMap((it, index) =>
    it.type === "sync" ? [index] : [],
  );
  return [...ends, operations.length].flatMap((end) =>
    [
      [none, none],
      [all, all],
      [all, none],
      [none, all],
      [some, some],
      [few, most],
      [most, few],
    ].map(([data, name]) => survivors(recorder, end, data, name)),
  );
}

function recording(root, options, action) {
  disk.recorder = new Recorder(root, options);
  try {
    action();
    return disk.recorder;
  } finally {
    disk.recorder = null;
  }
}

function put(root, path, text) {
  fs.mkdirSync(dirname(join(root, path)), { recursive: true });
  fs.writeFileSync(join(root, path), text);
}

function fixture() {
  const dataDir = newFolder();
  const database = new Database(join(dataDir, "bb.db"));
  databases.push(database);
  database.pragma("journal_mode = wal");
  database.pragma("wal_autocheckpoint = 0");
  database.exec("CREATE TABLE log (id INTEGER PRIMARY KEY, body BLOB)");
  const insert = database.prepare("INSERT INTO log (body) VALUES (?)");
  for (let row = 0; row < 60; row += 1) insert.run(Buffer.alloc(3000, row));
  database.pragma("wal_checkpoint(TRUNCATE)");
  put(dataDir, "config.json", "before");
  put(dataDir, "attachments/removed.txt", "before");
  put(dataDir, "plugins/one/state.json", "before");
  put(dataDir, "plugins/two/state.json", "untouched");
  const root = newFolder();
  const backup = join(root, "recovery");
  startSave({ dataDir, backup, stopped: true }).finish();
  return { dataDir, database, root, backup };
}

function saveChanges(f, { vacuum, ...options }) {
  const { dataDir, database, backup, root } = f;
  database.exec("UPDATE log SET body = randomblob(3000) WHERE id % 9 = 0");
  if (vacuum) database.exec("DELETE FROM log WHERE id % 3 = 0; VACUUM");
  database.pragma("wal_checkpoint(TRUNCATE)");
  database.exec("UPDATE log SET body = randomblob(3000) WHERE id % 10 = 0");
  put(dataDir, "config.json", "while it runs");
  put(dataDir, "plugins/one/added.json", "while it runs");
  return recording(root, options, () => {
    const save = startSave({ dataDir, backup });
    databases.push(save.database);
    database.exec("UPDATE log SET body = randomblob(3000) WHERE id % 7 = 0");
    put(dataDir, "config.json", "after");
    put(dataDir, "plugins/one/added.json", "after");
    put(dataDir, "plugins/one/late.json", "after");
    fs.rmSync(join(dataDir, "attachments/removed.txt"));
    save.finish();
  });
}

function saved(root) {
  const dataDir = newFolder();
  const aside = join(dataDir, "aside");
  restore({ dataDir, backup: join(root, "recovery"), aside });
  return JSON.stringify(hashes(dataDir));
}

const restored = new Map();

function tryRestore(recorder, operations) {
  const state = diskAfter(recorder, operations);
  const hash = createHash("sha256").update(state.folders.join("\n"));
  for (const [path, bytes] of state.files) {
    hash.update(`\n${path} ${bytes.length}\n`).update(bytes);
  }
  const key = hash.digest("hex");
  if (!restored.has(key)) {
    try {
      restored.set(key, saved(writeDisk(state)));
    } catch (error) {
      restored.set(key, String(error));
    }
  }
  return restored.get(key);
}

describe(
  "server install recovery point after a power cut",
  {
    timeout: 120_000,
  },
  () => {
    it.each([
      ["an update in place", false],
      ["a new copy after a VACUUM", true],
    ])("is whole wherever the power fails during %s", (_name, vacuum) => {
      const f = fixture();
      const before = saved(f.root);
      const recorder = saveChanges(f, { vacuum });
      const after = saved(f.root);
      expect(after).not.toBe(before);

      const cuts = cutsOf(recorder, 1);
      const found = cuts.map((operations) => tryRestore(recorder, operations));
      expect(cuts.length).toBeGreaterThan(100);
      expect(new Set(found)).toEqual(new Set([before, after]));
      expect(new Set(found.slice(-7))).toEqual(new Set([after]));
    });

    it.each([
      ["an update in place", false],
      ["a new copy after a VACUUM", true],
    ])("ends the same when the power fails again after %s", (_name, vacuum) => {
      const f = fixture();
      const known = [saved(f.root)];
      const recorder = saveChanges(f, { vacuum });
      known.push(saved(f.root));
      const first = cutsOf(recorder, 2);
      for (let index = 4; index < first.length; index += 13) {
        const expected = tryRestore(recorder, first[index]);
        expect(known).toContain(expected);
        const root = writeDisk(diskAfter(recorder, first[index]));
        const again = recording(root, {}, () => settle(join(root, "recovery")));
        const found = cutsOf(again, index).map((it) => tryRestore(again, it));
        expect(new Set(found)).toEqual(new Set([expected]));
      }
    });

    it("would notice a save that does not flush", () => {
      const f = fixture();
      const good = [saved(f.root)];
      const recorder = saveChanges(f, { vacuum: false, ignoreSyncs: true });
      good.push(saved(f.root));
      const random = randomFrom(3);
      const some = () => random() < 0.5;
      const found = Array.from({ length: 20 }, () =>
        tryRestore(
          recorder,
          survivors(recorder, recorder.operations.length, some, some),
        ),
      );
      expect(found.some((state) => !good.includes(state))).toBe(true);
    });
  },
);
