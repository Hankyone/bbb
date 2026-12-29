import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { copyFile, cp } from "node:fs/promises";
import { join } from "node:path";
import {
  openDatabase,
  PREPARED_VERSION,
  readThreadPicks,
  relocatePlugins,
  scrubDatabase,
} from "./isolated-database.mjs";
import { captureLayer, restorePages } from "./page-layers.mjs";

const DATABASE = "bb.db";

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

export function claimWorkspace(root) {
  mkdirSync(root, { recursive: true });
  const path = join(root, "in-use");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const file = openSync(path, "wx");
      writeSync(file, String(process.pid));
      closeSync(file);
      return () => unlinkSync(path);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = Number(readFileSync(path, "utf8"));
      if (owner > 0 && !isRunning(owner)) unlinkSync(path);
    }
  }
  throw new Error(
    `another scoreboard run is using ${root}; try again when it is done, or pass --prepared with your own folder`,
  );
}

function removeEverythingButDatabase(directory) {
  for (const name of readdirSync(directory)) {
    if (name !== DATABASE) {
      rmSync(join(directory, name), {
        recursive: true,
        force: true,
        maxRetries: 10,
      });
    }
  }
}

function workspacePaths({ golden, root }) {
  const dataDir = join(root, "data");
  return {
    dataDir,
    path: join(dataDir, DATABASE),
    source: join(golden, DATABASE),
    preparedLayer: join(root, "prepared"),
    baseLayer: join(root, "base"),
    baseFiles: join(root, "base-files"),
    metaPath: join(root, "meta.json"),
  };
}

function restore({ dataDir, path, source }, layers) {
  removeEverythingButDatabase(dataDir);
  return restorePages({ path, source, layers });
}

export function buildPrivatePlugins(checkout, toolchain) {
  execFileSync(
    process.execPath,
    [
      "--conditions=source",
      "--import",
      "tsx",
      join(import.meta.dirname, "build-private-plugins.mjs"),
      checkout,
      toolchain,
    ],
    { cwd: checkout, stdio: ["ignore", "ignore", "inherit"] },
  );
}

export async function restoreBase({ golden, root }) {
  const paths = workspacePaths({ golden, root });
  const restoredBytes = restore(paths, [paths.preparedLayer, paths.baseLayer]);
  await cp(paths.baseFiles, paths.dataDir, { recursive: true });
  return restoredBytes;
}

export async function openWorkspace({ checkout, golden, root, log }) {
  const release = claimWorkspace(root);
  const paths = workspacePaths({ golden, root });
  const {
    dataDir,
    path,
    source,
    preparedLayer,
    baseLayer,
    baseFiles,
    metaPath,
  } = paths;
  const closeCleanly = (work) => {
    const db = openDatabase(checkout, path);
    try {
      const result = work?.(db);
      db.pragma("wal_checkpoint(TRUNCATE)");
      return result;
    } finally {
      db.close();
    }
  };

  const prepare = async () => {
    const { size, mtimeMs } = statSync(source);
    const sourceKey = `${PREPARED_VERSION}:${size}:${mtimeMs}`;
    if (existsSync(metaPath) && existsSync(path)) {
      const meta = JSON.parse(readFileSync(metaPath, "utf8"));
      if (meta.sourceKey === sourceKey) return meta;
    }
    log("Preparing the scrubbed working copy of the golden database (once)");
    rmSync(metaPath, { force: true });
    mkdirSync(dataDir, { recursive: true });
    if (existsSync(path)) restore(paths, []);
    else await copyFile(source, path);
    if (existsSync(`${source}-wal`)) {
      await copyFile(`${source}-wal`, `${path}-wal`);
    }
    const picks = closeCleanly((db) => {
      scrubDatabase(db, Date.now());
      return readThreadPicks(db);
    });
    captureLayer({ path, source, layers: [], layer: preparedLayer });
    const meta = { sourceKey, ...picks };
    writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    return meta;
  };

  try {
    const meta = await prepare();
    return {
      meta,
      dataDir,
      release,
      async startFromPrepared(toolchain) {
        restore(paths, [preparedLayer]);
        await cp(toolchain, join(dataDir, "plugins"), { recursive: true });
        closeCleanly((db) => relocatePlugins(db, checkout));
      },
      editDatabase: closeCleanly,
      async captureBase() {
        closeCleanly();
        captureLayer({
          path,
          source,
          layers: [preparedLayer],
          layer: baseLayer,
        });
        rmSync(baseFiles, { recursive: true, force: true });
        await cp(dataDir, baseFiles, {
          recursive: true,
          filter: (from) => from !== path,
        });
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
