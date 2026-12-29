#!/usr/bin/env node
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { captureLayer, restorePages } from "./page-layers.mjs";

const HELP = `Give a folder a private copy of a big SQLite database, and put it back to the
same starting bytes later by rewriting only the pages that changed.

  node scripts/perf/reset-database.mjs --from <source.db> --to <folder> [--adopt]

The first call copies the database once. Every later call resets it. Stop
whatever has the copy open first. The source is only read.

  --adopt   The folder already holds a copy you made yourself: reuse its file
            instead of writing a new one. Its current contents are replaced.
`;

const isMissing = (path) => !existsSync(path);

function removeSidecars(path) {
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(`${path}${suffix}`)) unlinkSync(`${path}${suffix}`);
  }
}

function mergeWal(path) {
  const require = createRequire(
    new URL("../../packages/db/package.json", import.meta.url),
  );
  const Database = require("better-sqlite3");
  const db = new Database(path);
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}

export function resetDatabase({ from, to, adopt = false }) {
  const source = realpathSync(from);
  mkdirSync(to, { recursive: true });
  const path = join(realpathSync(to), basename(source));
  if (path.toLowerCase() === source.toLowerCase()) {
    throw new Error("--to must not be the folder of the source database");
  }
  const layer = `${path}.start`;
  const statePath = `${layer}.source.json`;
  const { size, mtimeMs } = statSync(source);
  const state = JSON.stringify({ source, size, mtimeMs });
  const known = existsSync(statePath);
  if (existsSync(path) && !known && !adopt) {
    throw new Error(
      `${path} was not made by this tool. Pass --adopt only if it is a throwaway copy`,
    );
  }
  removeSidecars(path);
  if (known && existsSync(path) && readFileSync(statePath, "utf8") === state) {
    return {
      path,
      writtenBytes: restorePages({ path, source, layers: [layer] }),
    };
  }
  rmSync(statePath, { force: true });
  let writtenBytes = 0;
  if (isMissing(path)) {
    copyFileSync(source, path);
    writtenBytes += size;
  } else {
    writtenBytes += restorePages({ path, source, layers: [] });
  }
  if (existsSync(`${source}-wal`)) {
    copyFileSync(`${source}-wal`, `${path}-wal`);
    writtenBytes += statSync(`${source}-wal`).size;
  }
  mergeWal(path);
  writtenBytes += captureLayer({ path, source, layers: [], layer });
  writeFileSync(statePath, state);
  return { path, writtenBytes };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      adopt: { type: "boolean" },
      from: { type: "string" },
      help: { type: "boolean", short: "h" },
      to: { type: "string" },
    },
  });
  if (values.help || values.from === undefined || values.to === undefined) {
    process.stdout.write(HELP);
    process.exitCode = values.help ? 0 : 2;
  } else {
    const { path, writtenBytes } = resetDatabase({
      from: resolve(values.from),
      to: resolve(values.to),
      adopt: values.adopt,
    });
    process.stdout.write(
      `${path} is ready; wrote ${(writtenBytes / 1024 / 1024).toFixed(1)} MB\n`,
    );
  }
}
