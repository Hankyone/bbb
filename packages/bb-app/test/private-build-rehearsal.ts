import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { vi, type TestContext } from "vitest";

export const scripts = resolve(
  import.meta.dirname,
  "../../../customizations/scripts/windows",
);

const FAKE_BB_APP = String.raw`
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const { join } = require("node:path");
const [command, ...rest] = process.argv.slice(2);
const option = (name) => rest[rest.indexOf(name) + 1];
const dataDir = option("--data-dir");
const build = JSON.parse(fs.readFileSync(join(__dirname, "build-info.json"), "utf8"));
const at = (...parts) => join(dataDir, ...parts);
const stopFile = at("stop-requested");
if (command === "stop") {
  if (!fs.existsSync(at("pid"))) process.exit(0);
  try { process.kill(Number(fs.readFileSync(at("pid"), "utf8")), 0); } catch { process.exit(0); }
  fs.writeFileSync(stopFile, "");
  const timer = setInterval(() => {
    if (!fs.existsSync(at("pid"))) process.exit(0);
  }, 10);
} else {
  const db = new DatabaseSync(at("bb.db"));
  const record = (event) => {
    const rows = createHash("sha256");
    for (const row of db.prepare("SELECT id, body FROM log ORDER BY id").iterate()) rows.update(row.id + row.body);
    const read = (path) => (fs.existsSync(path) ? fs.readFileSync(path, "utf8") : null);
    fs.appendFileSync(at("history.jsonl"), JSON.stringify({
      event,
      commit: build.commit,
      locked: fs.existsSync(at("daemon.lock.lock")),
      state: {
        rows: rows.digest("hex"),
        integrity: db.prepare("PRAGMA integrity_check").get().integrity_check,
        config: read(at("config.json")),
        attachment: read(at("attachments", "note.txt")),
        plugin: read(at("plugins", "example", "state.json")),
        added: read(at("plugins", "example", "added.json")),
      },
    }) + "\n");
  };
  record("start");
  const crashes = fs.readFileSync(at("history.jsonl"), "utf8").split('"start"').length;
  if (build.role === "crashes" || (build.role === "crashes-once" && crashes < 4)) {
    fs.mkdirSync(at("logs"), { recursive: true });
    fs.writeFileSync(at("logs", "process-host-daemon-startupFailure-" + crashes + ".json"), JSON.stringify({
      processName: "host-daemon",
      error: { message: "a file was locked" },
    }));
    process.exit(1);
  }
  fs.mkdirSync(at("daemon.lock.lock"), { recursive: true });
  fs.rmSync(stopFile, { force: true });
  fs.writeFileSync(at("pid"), String(process.pid));
  let connected = true;
  if (build.role === "old") {
    const insert = db.prepare("INSERT INTO log (body) VALUES (?)");
    const rewrite = db.prepare("UPDATE log SET body = ? WHERE id % 97 = ?");
    let tick = 0;
    setInterval(() => {
      tick += 1;
      db.exec("BEGIN");
      for (let i = 0; i < 20; i += 1) insert.run("row " + tick + "x".repeat(500));
      rewrite.run("rewritten " + tick, tick % 97);
      db.exec("COMMIT");
      if (tick % 5 === 0) db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
      fs.writeFileSync(at("attachments", "note.txt"), "note " + String(tick).padStart(8, "0"));
      fs.writeFileSync(at("plugins", "example", "state.json"), JSON.stringify({ tick }));
      fs.writeFileSync(at("config.json"), JSON.stringify({ tick }));
      if (fs.existsSync(stopFile)) {
        record("stop");
        fs.rmSync(at("pid"));
        process.kill(process.pid, "SIGKILL");
      }
    }, 5);
  } else {
    setInterval(() => {
      if (!fs.existsSync(stopFile)) return;
      fs.rmSync(at("pid"));
      process.exit(0);
    }, 10);
    if (build.role === "broken") {
      db.exec("DELETE FROM log; VACUUM; CREATE TABLE migrated (id)");
      fs.writeFileSync(at("config.json"), "broken");
      fs.rmSync(at("attachments"), { recursive: true });
      fs.writeFileSync(at("plugins", "example", "added.json"), "broken");
      connected = false;
    }
  }
  const serve = (port, body) => http.createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(body(request.url)));
  }).listen(Number(port), "127.0.0.1");
  serve(option("--server-port"), (url) => url === "/health" ? { ok: true } : { currentVersion: build.version });
  serve(option("--host-daemon-port"), () => ({ connected }));
}
`;
const FAKE_BB_CLI = `console.log(JSON.stringify({ plugins: [] }));`;
async function removeRehearsal(dir: string) {
  writeFileSync(join(dir, "rehearsal-server-task-disabled"), "");
  await promisify(execFile)(
    process.execPath,
    [
      join(dir, "npm/node_modules/bb-app/dist/bb-app.js"),
      "stop",
      "--data-dir",
      dir,
    ],
    { timeout: 10_000, windowsHide: true },
  ).catch(() => {});
  rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 200,
  });
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function writePackage(prefix: string, role: string, commit: string) {
  const packageDir = join(prefix, "node_modules", "bb-app");
  write(join(packageDir, "dist", "bb-app.js"), FAKE_BB_APP);
  write(join(packageDir, "dist", "bb.js"), FAKE_BB_CLI);
  write(join(packageDir, "server", "dist", "index.js"), "");
  write(
    join(packageDir, "dist", "build-info.json"),
    JSON.stringify({ role, commit, version: "1.0.0" }),
  );
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  await new Promise((done) => server.close(done));
  if (address === null || typeof address === "string") throw new Error("port");
  return address.port;
}

export const OLD = "a".repeat(40);
export const NEW = "b".repeat(40);

export async function prepareRehearsal(options: {
  role: "healthy" | "broken" | "crashes-once" | "crashes";
  journal?: "wal" | "delete";
  olderBackups?: string[];
  scripts?: string;
  rows?: number;
  onTestFinished: TestContext["onTestFinished"];
}) {
  const { onTestFinished } = options;
  const dataDir = mkdtempSync(join(tmpdir(), "bb-install-rehearsal-"));
  onTestFinished(() => removeRehearsal(dataDir));
  const database = new DatabaseSync(join(dataDir, "bb.db"));
  database.exec(`PRAGMA journal_mode = ${options.journal ?? "wal"}`);
  database.exec("CREATE TABLE log (id INTEGER PRIMARY KEY, body TEXT)");
  database.exec(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${options.rows ?? 40000}) INSERT INTO log (body) SELECT hex(randomblob(400)) FROM n`,
  );
  database.close();
  write(join(dataDir, "config.json"), "{}");
  write(join(dataDir, "attachments", "note.txt"), "note");
  write(join(dataDir, "attachments", "old", "kept.txt"), "kept");
  write(join(dataDir, "plugins", "example", "state.json"), "{}");
  writePackage(join(dataDir, "npm"), "old", OLD);
  const launcher = readFileSync(join(scripts, "start-bb-server.ps1"), "utf8");
  write(join(dataDir, "start-bb-server.ps1"), `${launcher}# previous\n`);

  const stageDir = join(dataDir, "private-build-stage");
  const preparedPrefix = join(stageDir, "prefix-ready");
  writePackage(preparedPrefix, options.role, NEW);
  for (const name of ["skills", "theme"]) {
    write(join(preparedPrefix, "private-customizations", name, "x/x.md"), "x");
  }
  write(join(stageDir, "bb-app.tgz"), "archive");
  write(
    join(stageDir, "build.json"),
    JSON.stringify({
      preparedPrefix,
      tarball: join(stageDir, "bb-app.tgz"),
      commit: NEW,
      version: "1.0.0",
    }),
  );
  for (const name of options.olderBackups ?? []) {
    write(join(dataDir, "backups", name, "bb.db"), "older");
  }

  const ports = [await freePort(), await freePort()];
  const start = [
    join(dataDir, "npm/node_modules/bb-app/dist/bb-app.js"),
    "start",
    "--data-dir",
    dataDir,
    "--server-port",
    String(ports[0]),
    "--host-daemon-port",
    String(ports[1]),
  ];
  spawn(process.execPath, start, { stdio: "ignore", windowsHide: true });
  await vi.waitUntil(() => existsSync(join(dataDir, "pid")), {
    timeout: 15_000,
  });
  const install = () =>
    spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        join(options.scripts ?? scripts, "install-prepared-bb.ps1"),
        "-Run",
        "-DataDir",
        dataDir,
        "-ServerPort",
        String(ports[0]),
        "-HostDaemonPort",
        String(ports[1]),
        "-HealthTimeoutSeconds",
        "6",
      ],
      { stdio: "ignore", windowsHide: true },
    );
  return { dataDir, ports, install };
}

export function readLogs(dataDir: string) {
  const logs = join(dataDir, "logs");
  return readdirSync(logs)
    .filter((name) => name.startsWith("private-build-"))
    .map((name) => readFileSync(join(logs, name), "utf8"))
    .join("\n");
}

export function readHistory(dataDir: string) {
  return readFileSync(join(dataDir, "history.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          event: string;
          commit: string;
          locked: boolean;
          state: unknown;
        },
    );
}

export function readInstallRecord(dataDir: string) {
  return JSON.parse(
    readFileSync(join(dataDir, "private-build-install.json"), "utf8"),
  ) as { phase: string; message: string | null };
}

export async function rehearse(
  options: Parameters<typeof prepareRehearsal>[0],
) {
  const { dataDir, install } = await prepareRehearsal(options);
  const [code] = (await once(install(), "exit")) as [number | null];
  return {
    dataDir,
    code,
    history: readHistory(dataDir),
    log: readLogs(dataDir),
    phase: readInstallRecord(dataDir).phase,
    backups: readdirSync(join(dataDir, "backups")).sort(),
  };
}
