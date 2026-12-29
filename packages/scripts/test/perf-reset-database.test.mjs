import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  captureLayer,
  restorePages,
} from "../../../scripts/perf/page-layers.mjs";
import { resetDatabase } from "../../../scripts/perf/reset-database.mjs";

const Database = createRequire(
  new URL("../../db/package.json", import.meta.url),
)("better-sqlite3");
const PAGE = 4_096;

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "bb-reset-database-"));
  onTestFinished(() => rmSync(directory, { recursive: true }));
  return directory;
}

it("returns a changed file to its earlier bytes by rewriting only changed pages", () => {
  const directory = temporaryDirectory();
  const pages = 5_000;
  const source = join(directory, "source");
  const path = join(directory, "working");
  const original = Buffer.alloc(pages * PAGE, 1);
  writeFileSync(source, original);

  const prepared = Buffer.from(original.subarray(0, (pages - 3) * PAGE));
  prepared.fill(2, 7 * PAGE, 8 * PAGE);
  writeFileSync(path, prepared);
  const preparedLayer = join(directory, "prepared");
  expect(captureLayer({ path, source, layers: [], layer: preparedLayer })).toBe(
    PAGE,
  );

  const base = Buffer.concat([prepared, Buffer.alloc(9 * PAGE, 3)]);
  base.fill(4, 4_000 * PAGE, 4_001 * PAGE);
  base.fill(1, 7 * PAGE, 8 * PAGE);
  writeFileSync(path, base);
  const baseLayer = join(directory, "base");
  captureLayer({ path, source, layers: [preparedLayer], layer: baseLayer });

  const used = Buffer.concat([base, Buffer.alloc(20 * PAGE, 9)]);
  used.fill(9, 12 * PAGE, 13 * PAGE);
  writeFileSync(path, used);
  const layers = [preparedLayer, baseLayer];
  expect(restorePages({ path, source, layers })).toBe(PAGE);
  expect(readFileSync(path).equals(base)).toBe(true);

  writeFileSync(path, used.subarray(0, 100 * PAGE));
  restorePages({ path, source, layers: [preparedLayer] });
  expect(readFileSync(path).equals(prepared)).toBe(true);
  expect(readFileSync(source).equals(original)).toBe(true);
});

it("resets a used database, keeping rows that were only in the source's WAL", () => {
  const directory = temporaryDirectory();
  const from = join(directory, "bb.db");
  const to = join(directory, "copy");
  const source = new Database(from);
  source.pragma("journal_mode = WAL");
  source.exec("create table t (id integer primary key, body text)");
  const insert = source.prepare("insert into t (body) values (?)");
  for (let row = 0; row < 500; row += 1) insert.run("x".repeat(2_000));
  source.pragma("wal_checkpoint(TRUNCATE)");
  insert.run("only in the WAL");
  onTestFinished(() => source.close());
  const sourceBytes = readFileSync(from);

  const { path } = resetDatabase({ from, to });
  const start = readFileSync(path);
  const count = () => {
    const db = new Database(path);
    try {
      return db.prepare("select count(*) as n from t").get().n;
    } finally {
      db.close();
    }
  };
  expect(count()).toBe(501);

  const used = new Database(path);
  used.exec("delete from t where id > 400; insert into t (body) values ('y')");
  expect(() => resetDatabase({ from, to })).toThrow();
  used.close();

  const { writtenBytes } = resetDatabase({ from, to });
  expect(readFileSync(path).equals(start)).toBe(true);
  expect(writtenBytes).toBeLessThan(start.length / 2);
  expect(readFileSync(from).equals(sourceBytes)).toBe(true);
});

it("refuses to overwrite a database it did not create", () => {
  const directory = temporaryDirectory();
  const from = join(directory, "bb.db");
  const to = join(directory, "copy");
  new Database(from).exec("create table t (id integer)").close();
  const { path } = resetDatabase({ from, to });
  rmSync(`${path}.start.source.json`);
  const before = readFileSync(path);
  expect(() => resetDatabase({ from, to })).toThrow("not made by this tool");
  expect(() => resetDatabase({ from, to: directory })).toThrow(
    "must not be the folder of the source",
  );
  expect(readFileSync(path).equals(before)).toBe(true);
  resetDatabase({ from, to, adopt: true });
});
