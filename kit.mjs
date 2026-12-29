#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const BRAND = { name: "bbb", slug: "bbb", repo: "Hankyone/bbb" };
const RELEASE_URL = `https://github.com/${BRAND.repo}/releases/latest/download`;
const WINDOWS = process.platform === "win32";
const SELF = fileURLToPath(import.meta.url);
const HEALTH_TIMEOUT_MS = 180_000;
const BUILT_IN_AGENTS = {
  "claude-code": "claude",
  codex: "codex",
  pi: "pi",
  "acp-grok": "grok",
  "acp-opencode": "opencode",
  "acp-omp": "omp",
  "acp-hermes-agent": "hermes",
  "acp-antigravity": "agy",
  "acp-fx": "fx",
};
const ADDABLE_AGENTS = {
  auggie: ["Auggie", "auggie", "--acp"],
  cline: ["Cline", "cline", "--acp"],
  cursor: ["Cursor", "cursor-agent", "acp"],
  devin: ["Devin", "devin", "acp"],
  "factory-droid": [
    "Factory Droid",
    "droid",
    "exec",
    "--output-format",
    "acp-daemon",
  ],
  "github-copilot-cli": ["GitHub Copilot", "copilot", "--acp"],
  goose: ["goose", "goose", "acp"],
  junie: ["Junie", "junie", "--acp=true"],
  kilo: ["Kilo", "kilo", "acp"],
  "kimi-code": ["Kimi Code", "kimi", "acp"],
  kiro: ["Kiro", "kiro-cli", "acp"],
  "mistral-vibe": ["Mistral Vibe", "vibe-acp"],
  qoder: ["Qoder", "qodercli", "--acp"],
  "qwen-code": ["Qwen Code", "qwen", "--acp"],
};
const AGENT_TEST_TIMEOUT_MS = 180_000;

const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  strict: false,
  options: {
    home: { type: "string" },
    from: { type: "string" },
    port: { type: "string" },
    skip: { type: "string" },
    apply: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});
const command = positionals[0] ?? "help";
const installedKit = existsSync(join(dirname(SELF), "state.json"));
const HOME = resolve(
  options.home ??
    (installedKit ? dirname(SELF) : join(homedir(), `.${BRAND.slug}`)),
);
const at = (...parts) => join(HOME, ...parts);
const DATA = at("data");
const STATE_PATH = at("state.json");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.next`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${path}.next`, path);
};
const say = (message) => process.stderr.write(`${message}\n`);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

function readState() {
  if (!existsSync(STATE_PATH)) {
    throw new Error(
      `${BRAND.name} is not installed in ${HOME}. Run: node kit.mjs install`,
    );
  }
  return readJson(STATE_PATH);
}

function saveState(change) {
  const state = existsSync(STATE_PATH) ? readJson(STATE_PATH) : {};
  writeJson(STATE_PATH, { ...state, ...change });
}

function cleanEnvironment(state) {
  const keep = new Set(["CLAUDE_CONFIG_DIR", "CODEX_HOME"]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        keep.has(key) ||
        !/^(BB_|CLAUDE|CODEX_|NODE_OPTIONS$|ANTHROPIC_BASE_URL$|ELECTRON_RUN_AS_NODE$)/i.test(
          key,
        ),
    ),
  );
  if (state?.path) {
    const pathKey =
      Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
    env[pathKey] = withPath(env[pathKey], state);
  }
  return env;
}

function withPath(current, state) {
  const folders = `${current ?? ""}${delimiter}${state.path ?? ""}`;
  return [...new Set(folders.split(delimiter))].filter(Boolean).join(delimiter);
}

function run(file, args, extra = {}) {
  const result = spawnSync(file, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...extra,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
    throw new Error(
      `${basename(file)} ${args.slice(0, 3).join(" ")} failed: ${detail.slice(-1500)}`,
    );
  }
  return (result.stdout ?? "").trim();
}

function findOnPath(name) {
  const extensions = WINDOWS ? [".exe", ".cmd", ".bat"] : [""];
  for (const folder of (process.env.PATH ?? process.env.Path ?? "").split(
    delimiter,
  )) {
    for (const extension of extensions) {
      const candidate = join(folder, `${name}${extension}`);
      if (folder && existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function packageRoot(tag) {
  const app = at("versions", tag, "app");
  const windowsLayout = join(app, "node_modules", "bb-app");
  return WINDOWS || existsSync(windowsLayout)
    ? windowsLayout
    : join(app, "lib", "node_modules", "bb-app");
}

const serverUrl = (state) => `http://127.0.0.1:${state.port}`;

const cliEnvironment = (state) => ({
  ...cleanEnvironment(state),
  BB_DATA_DIR: DATA,
  BB_SERVER_URL: serverUrl(state),
  BB_HOST_DAEMON_PORT: String(state.port + 1),
});

function bb(args, { json = false } = {}) {
  const state = readState();
  const output = run(
    process.execPath,
    [
      join(packageRoot(state.tag), "dist", "bb.js"),
      ...args,
      ...(json ? ["--json"] : []),
    ],
    {
      cwd: homedir(),
      env: cliEnvironment(state),
    },
  );
  return json ? JSON.parse(output) : output;
}

function portFree(port) {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });
}

async function choosePort() {
  if (options.port) return Number(options.port);
  for (let port = 38886; port < 39886; port += 100) {
    if ((await portFree(port)) && (await portFree(port + 1))) return port;
  }
  throw new Error("No free port found. Pass --port with a free port.");
}

async function healthy(state) {
  const ask = async (url) =>
    (await fetch(url, { signal: AbortSignal.timeout(3_000) })).json();
  try {
    const [server, daemon] = await Promise.all([
      ask(`${serverUrl(state)}/health`),
      ask(`http://127.0.0.1:${state.port + 1}/status`),
    ]);
    return server.ok === true && daemon.connected === true;
  } catch {
    return false;
  }
}

async function start() {
  const state = readState();
  if (await healthy(state)) return state;
  saveState({ path: withPath(process.env.PATH ?? process.env.Path, state) });
  mkdirSync(at("logs"), { recursive: true });
  const log = openSync(at("logs", "bb.log"), "a");
  const child = spawn(
    process.execPath,
    [
      join(packageRoot(state.tag), "dist", "bb-app.js"),
      "start",
      "--data-dir",
      DATA,
      "--server-port",
      String(state.port),
      "--host-daemon-port",
      String(state.port + 1),
      "--bundled",
    ],
    {
      cwd: homedir(),
      detached: true,
      env: {
        ...cleanEnvironment(state),
        BB_DATA_DIR: DATA,
        BB_RELEASE_TAG: state.tag,
        BB_SKIP_ONBOARDING: "1",
        BB_TELEMETRY: "false",
      },
      stdio: ["ignore", log, log],
      windowsHide: true,
    },
  );
  let exited = false;
  child.once("exit", () => (exited = true));
  child.unref();
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (!(await healthy(state))) {
    if (exited || Date.now() > deadline) {
      throw new Error(
        `bb did not start. Last lines of ${at("logs", "bb.log")}:\n${readFileSync(at("logs", "bb.log"), "utf8").slice(-2000)}`,
      );
    }
    await delay(500);
  }
  return state;
}

async function checkCommandsStayHere() {
  const response = await fetch(`${serverUrl(readState())}/api/v1/hosts`);
  const here = (await response.json()).map(({ id }) => id).sort();
  const reached = bb(["machine", "list"], { json: true })
    .map(({ id }) => id)
    .sort();
  if (here.length === 0 || here.join() !== reached.join()) {
    throw new Error(
      `bb commands reach a different bb than the one in ${HOME}. Nothing was changed in it.`,
    );
  }
}

async function stop() {
  const state = readState();
  if (!(await portFree(state.port))) {
    run(
      process.execPath,
      [
        join(packageRoot(state.tag), "dist", "bb-app.js"),
        "stop",
        "--data-dir",
        DATA,
      ],
      { cwd: homedir(), env: cleanEnvironment(state), timeout: 90_000 },
    );
  }
  const deadline = Date.now() + 60_000;
  while (!(await portFree(state.port))) {
    if (Date.now() > deadline) throw new Error("bb is still running.");
    await delay(300);
  }
}

async function readRelease() {
  if (options.from)
    return readJson(join(resolve(options.from), "release.json"));
  const response = await fetch(`${RELEASE_URL}/release.json`);
  if (!response.ok) {
    throw new Error(
      `Could not read the latest release (HTTP ${response.status}).`,
    );
  }
  return response.json();
}

async function fetchBundle(release, folder) {
  const target = join(folder, basename(release.bundle.file));
  if (options.from) {
    cpSync(join(resolve(options.from), release.bundle.file), target);
  } else {
    say(`Downloading ${release.tag}…`);
    const response = await fetch(`${RELEASE_URL}/${release.bundle.file}`);
    if (!response.ok) {
      throw new Error(`Download failed (HTTP ${response.status}).`);
    }
    writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  if (hash.digest("hex") !== release.bundle.sha256) {
    throw new Error("The download does not match its checksum.");
  }
  return target;
}

async function prepareVersion(release) {
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(release.tag)) {
    throw new Error(`Unexpected release tag: ${release.tag}`);
  }
  const target = at("versions", release.tag);
  if (existsSync(target)) return;
  const partial = `${target}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const bundle = await fetchBundle(release, partial);
  const tar = WINDOWS
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
  run(tar, ["-xf", basename(bundle)], { cwd: partial });
  rmSync(bundle);
  say("Installing bb. This can take a few minutes the first time…");
  const npm = findOnPath("npm");
  if (npm === null) throw new Error("npm was not found. Install Node.js.");
  const install = [
    "install",
    "-g",
    "--no-audit",
    "--no-fund",
    "--allow-scripts=better-sqlite3,node-pty,@parcel/watcher",
    "--prefix",
    WINDOWS ? `"${join(partial, "app")}"` : join(partial, "app"),
    "./bb-app.tgz",
  ];
  const options = { cwd: partial, env: cleanEnvironment() };
  if (WINDOWS) {
    run([`"${npm}"`, ...install].join(" "), [], { ...options, shell: true });
  } else {
    run(npm, install, options);
  }
  rmSync(join(partial, "bb-app.tgz"));
  renameSync(partial, target);
}

function placeFiles(tag) {
  const version = at("versions", tag);
  const replaceEach = (from, to) => {
    if (!existsSync(from)) return;
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
      rmSync(join(to, name), { recursive: true, force: true });
      cpSync(join(from, name), join(to, name), { recursive: true });
    }
  };
  replaceEach(join(version, "plugins"), at("plugins"));
  replaceEach(join(version, "skills"), join(DATA, "skills"));
  for (const name of ["kit.mjs", "SETUP.md", "UPDATE.md"]) {
    cpSync(join(version, name), at(name));
  }
}

function installPlugins() {
  const state = readState();
  const release = readJson(at("versions", state.tag, "release.json"));
  const skip = new Set((options.skip ?? "").split(",").filter(Boolean));
  const offered = new Set(state.offeredPlugins ?? []);
  const failures = [];
  for (const plugin of release.plugins) {
    if (offered.has(plugin.id) || skip.has(plugin.id)) {
      offered.add(plugin.id);
      continue;
    }
    try {
      bb(["plugin", "install", at("plugins", plugin.id), "--yes"]);
      offered.add(plugin.id);
    } catch (error) {
      failures.push(`${plugin.id}: ${error.message}`);
    }
  }
  saveState({ offeredPlugins: [...offered] });
  return failures;
}

function applyDefaults() {
  const state = readState();
  const defaults = readJson(at("versions", state.tag, "defaults.json"));
  const applied = new Set(state.appliedDefaults ?? []);
  const plugins = pluginList();
  const present = new Set(plugins.map((plugin) => plugin.id));
  const enabled = new Set(
    plugins.filter((plugin) => plugin.enabled).map((plugin) => plugin.id),
  );
  const preferences = bb(["settings", "ui", "list"], {
    json: true,
  }).preferences;
  const pending = defaults.filter(
    (entry) =>
      !applied.has(entry.id) &&
      (entry.platforms === undefined ||
        entry.platforms.includes(process.platform)) &&
      (entry.needsPlugin === undefined || enabled.has(entry.needsPlugin)),
  );
  for (const entry of pending) {
    const untouched =
      !present.has(entry.addsPlugin) &&
      (entry.uiPreference === undefined ||
        preferences[entry.uiPreference]?.revision === 0);
    if (untouched) bb(entry.command);
    applied.add(entry.id);
  }
  saveState({ appliedDefaults: [...applied] });
}

function pluginList() {
  const listed = bb(["plugin", "list"], { json: true });
  return Array.isArray(listed) ? listed : listed.plugins;
}

function brokenPlugins() {
  const own = new Set(readState().offeredPlugins ?? []);
  return pluginList()
    .filter(
      (plugin) =>
        own.has(plugin.id) && plugin.enabled && plugin.status !== "running",
    )
    .map((plugin) => `${plugin.id}: ${plugin.statusDetail ?? plugin.status}`);
}

function checkNode() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return (major === 22 && minor >= 19) || major === 24 || major === 26;
}

async function check() {
  const officialData = join(homedir(), ".bb", "bb.db");
  return {
    platform: `${process.platform}-${process.arch}`,
    node: { version: process.versions.node, supported: checkNode() },
    git: findOnPath("git") !== null,
    githubCli: findOnPath("gh") !== null,
    agents: [
      ...Object.entries(BUILT_IN_AGENTS),
      ...Object.entries(ADDABLE_AGENTS).map(([id, [, name]]) => [id, name]),
    ]
      .filter(([, name]) => findOnPath(name) !== null)
      .map(([id]) => id),
    officialBb: existsSync(officialData),
    installed: existsSync(STATE_PATH) ? readState().tag : null,
    home: HOME,
    port: existsSync(STATE_PATH) ? readState().port : await choosePort(),
  };
}

async function install() {
  if (existsSync(STATE_PATH)) {
    const state = readState();
    if (state.setupComplete) {
      throw new Error(
        `Already installed (${state.tag}). To update, run: node kit.mjs update`,
      );
    }
  }
  if (!checkNode()) {
    throw new Error(
      `bb needs Node.js 22.19 or newer, 24, or 26. This is ${process.versions.node}.`,
    );
  }
  const release = await readRelease();
  await prepareVersion(release);
  saveState({
    release: release.release,
    tag: release.tag,
    port: existsSync(STATE_PATH) ? readState().port : await choosePort(),
    path: process.env.PATH ?? process.env.Path ?? "",
  });
  placeFiles(release.tag);
  await start();
  await checkCommandsStayHere();
  say("Adding plugins and defaults…");
  const failures = installPlugins();
  applyDefaults();
  saveState({ setupComplete: true });
  return {
    installed: release.tag,
    url: serverUrl(readState()),
    kit: at("kit.mjs"),
    pluginProblems: [...failures, ...brokenPlugins()],
  };
}

const NOT_BACKED_UP = new Set([
  "attachments",
  "backups",
  "logs",
  "runtime",
  "skills",
  "theme",
  "thread-storage",
  "worktrees",
]);

function copyData(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (NOT_BACKED_UP.has(name) || name.endsWith(".lock")) continue;
    rmSync(join(to, name), { recursive: true, force: true });
    cpSync(join(from, name), join(to, name), { recursive: true });
  }
}

function restoreData(backup) {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(join(DATA, `bb.db${suffix}`), { force: true });
  }
  copyData(backup, DATA);
}

async function applyUpdate() {
  const release = readJson(at("pending-update.json"));
  const before = readState();
  const backup = at("backups", before.tag);
  const finish = (outcome) => {
    writeJson(at("last-update.json"), {
      from: before.tag,
      to: release.tag,
      finishedAt: new Date().toISOString(),
      ...outcome,
    });
    rmSync(at("pending-update.json"), { force: true });
  };
  let backedUp = false;
  try {
    await stop();
    rmSync(backup, { recursive: true, force: true });
    copyData(DATA, backup);
    backedUp = true;
    saveState({ release: release.release, tag: release.tag });
    placeFiles(release.tag);
    await start();
    const failures = installPlugins();
    applyDefaults();
    const problems = [...failures, ...brokenPlugins()];
    for (const area of ["versions", "backups"]) {
      for (const name of readdirSync(at(area))) {
        if (name !== release.tag && name !== before.tag) {
          rmSync(at(area, name), { recursive: true, force: true });
        }
      }
    }
    finish({ ok: true, pluginProblems: problems });
  } catch (error) {
    try {
      await stop().catch(() => {});
      writeJson(STATE_PATH, before);
      if (backedUp) {
        restoreData(backup);
        placeFiles(before.tag);
      }
      await start();
      finish({ ok: false, restored: true, error: error.message });
    } catch (restoreError) {
      finish({
        ok: false,
        restored: false,
        error: error.message,
        restoreError: restoreError.message,
      });
    }
  }
}

async function update() {
  const state = readState();
  const release = await readRelease();
  if (release.release <= state.release) {
    return { upToDate: true, installed: state.tag };
  }
  await prepareVersion(release);
  const summary = {
    upToDate: false,
    installed: state.tag,
    available: release.tag,
    changes: release.changes,
  };
  if (!options.apply) return { ...summary, ready: true };
  writeJson(at("pending-update.json"), release);
  rmSync(at("last-update.json"), { force: true });
  mkdirSync(at("logs"), { recursive: true });
  const log = openSync(at("logs", "update.log"), "a");
  spawn(
    process.execPath,
    [
      join(at("versions", release.tag), "kit.mjs"),
      "apply-update",
      "--home",
      HOME,
    ],
    {
      cwd: homedir(),
      detached: true,
      env: cleanEnvironment(state),
      stdio: ["ignore", log, log],
      windowsHide: true,
    },
  ).unref();
  return { ...summary, applying: true, result: at("last-update.json") };
}

async function announce() {
  const state = readState();
  const release = await readRelease();
  if (release.release <= state.release || state.announced === release.tag) {
    return { announced: false };
  }
  bb([
    "thread",
    "spawn",
    "--project",
    "proj_personal",
    "--title",
    `${BRAND.name} ${release.tag} is available`,
    "--prompt",
    `A new release of ${BRAND.name}, ${release.tag}, is available. Read ${at("UPDATE.md")} and follow it. Start by telling me what is new in plain language, and ask me before you install anything.`,
  ]);
  saveState({ announced: release.tag });
  return { announced: release.tag };
}

function watchReleases() {
  const name = `Check for ${BRAND.name} updates`;
  const listed = bb(["automation", "list", "--project", "proj_personal"], {
    json: true,
  });
  const automations = Array.isArray(listed)
    ? listed
    : (listed.automations ?? []);
  if (automations.some((automation) => automation.name === name)) {
    return { watching: true };
  }
  const script = at("check-for-updates.mjs");
  writeFileSync(
    script,
    `import { spawnSync } from "node:child_process";\nconst result = spawnSync(process.execPath, [${JSON.stringify(at("kit.mjs"))}, "announce"], { stdio: "inherit", windowsHide: true });\nprocess.exit(result.status ?? 1);\n`,
  );
  const host = bb(["machine", "list"], { json: true })[0];
  bb([
    "automation",
    "create",
    "--project",
    "proj_personal",
    "--name",
    name,
    "--cron",
    "0 10 * * *",
    "--timezone",
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    "--script-file",
    script,
    "--host",
    host.id,
    "--working-directory",
    "automation-storage",
  ]);
  return { watching: true };
}

async function agents() {
  const state = readState();
  const response = await fetch(
    `${serverUrl(state)}/api/v1/system/providers/state`,
    { signal: AbortSignal.timeout(60_000) },
  );
  if (!response.ok) {
    throw new Error(`Could not read the agents (HTTP ${response.status}).`);
  }
  const inBb = (await response.json()).providers.map((agent) => {
    const signIn = agent.localLoginCommand ?? agent.loginCommand;
    return {
      id: agent.providerId,
      name: agent.displayName,
      status:
        agent.status === "ready" && signIn === null
          ? "installed, sign-in unknown"
          : agent.status,
      ...(agent.statusMessage ? { message: agent.statusMessage } : {}),
      ...(agent.status === "ready" || signIn === null ? {} : { signIn }),
    };
  });
  const known = new Set(inBb.map(({ id }) => id));
  return {
    inBb,
    canBeAdded: Object.entries(ADDABLE_AGENTS)
      .filter(
        ([id, [, name]]) =>
          !known.has(`acp-${id}`) && findOnPath(name) !== null,
      )
      .map(([id, [name]]) => ({ id, name })),
  };
}

function addAgents(ids) {
  if (ids.length === 0) throw new Error("Name the agents to add.");
  const { values } = bb(["plugin", "config", "provider-acp"], { json: true });
  const custom = values.customAgents ? JSON.parse(values.customAgents) : [];
  for (const id of ids) {
    const agent = ADDABLE_AGENTS[id];
    if (!agent) {
      throw new Error(
        `This kit does not know "${id}". Try: node kit.mjs bb acp registry`,
      );
    }
    const [displayName, name, ...args] = agent;
    if (findOnPath(name) === null) {
      throw new Error(`${displayName} is not installed ("${name}" not found).`);
    }
    if (!custom.some((entry) => entry.id === id)) {
      custom.push({ id, displayName, command: name, args });
    }
  }
  bb([
    "plugin",
    "config",
    "provider-acp",
    "set",
    "customAgents",
    JSON.stringify(custom),
  ]);
  return { added: ids.map((id) => `acp-${id}`) };
}

async function readModelError(id) {
  const response = await fetch(
    `${serverUrl(readState())}/api/v1/system/execution-options?providerId=${encodeURIComponent(id)}`,
    { signal: AbortSignal.timeout(60_000) },
  );
  const error = response.ok ? (await response.json()).modelLoadError : null;
  return error === null ? null : (error.detail ?? error.code);
}

function readTurnError(thread) {
  const log = bb(["thread", "log", thread]);
  return /── Error ─+\r?\n([\s\S]*?)(?:(?:\r?\n){2}|\s*$)/
    .exec(log)?.[1]
    .trim();
}

async function testAgent(id) {
  let thread = null;
  try {
    const modelError = await readModelError(id);
    if (modelError !== null) return { id, works: false, said: modelError };
    ({ id: thread } = bb(
      [
        "thread",
        "spawn",
        "--project",
        "proj_personal",
        "--provider",
        id,
        "--title",
        "Agent check",
        "--prompt",
        "Reply with only the word ready. Do not use any tools.",
      ],
      { json: true },
    ));
    const deadline = Date.now() + AGENT_TEST_TIMEOUT_MS;
    let view;
    do {
      if (Date.now() > deadline) throw new Error("No answer in 3 minutes.");
      await delay(2_000);
      view = bb(["thread", "show", thread], { json: true }).thread;
    } while (!["idle", "error"].includes(view.status));
    const { output } = bb(["thread", "output", thread], { json: true });
    const works = view.status === "idle" && /ready/i.test(output ?? "");
    return {
      id,
      works,
      ...(works
        ? {}
        : { said: readTurnError(thread) || output || view.status }),
    };
  } catch (error) {
    const [, reason] = /Error: (.+)/.exec(error.message) ?? [];
    return { id, works: false, said: reason ?? error.message };
  } finally {
    if (thread) bb(["thread", "delete", thread, "--yes"]);
  }
}

async function testAgents(ids) {
  if (ids.length === 0) throw new Error("Name the agents to test.");
  return Promise.all(ids.map(testAgent));
}

const LIMITS = ["accept-edits", "auto", "full"];

async function permissions(limit) {
  const state = readState();
  const [machine] = bb(["machine", "list"], { json: true });
  if (limit === undefined) return { limit: machine.maxPermissionMode };
  if (!LIMITS.includes(limit)) {
    throw new Error(`Choose one of: ${LIMITS.join(", ")}`);
  }
  if (
    process.env.BB_THREAD_ID &&
    LIMITS.indexOf(limit) > LIMITS.indexOf(machine.maxPermissionMode)
  ) {
    throw new Error(
      "An agent inside bb cannot raise its own limit. Change it in Settings → Machines.",
    );
  }
  const response = await fetch(
    `${serverUrl(state)}/api/v1/hosts/${machine.id}/permission-ceiling`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ maxPermissionMode: limit }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Could not set the limit (HTTP ${response.status}): ${(await response.text()).slice(0, 300)}`,
    );
  }
  return { limit: (await response.json()).maxPermissionMode };
}

const xml = (text) =>
  text.replace(
    /[&<>]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c],
  );

function autostartFile() {
  if (WINDOWS) {
    return join(
      process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"),
      "Microsoft/Windows/Start Menu/Programs/Startup",
      `${BRAND.slug}.vbs`,
    );
  }
  return process.platform === "darwin"
    ? join(homedir(), "Library/LaunchAgents", `app.${BRAND.slug}.plist`)
    : join(homedir(), ".config/systemd/user", `${BRAND.slug}.service`);
}

function autostart(setting) {
  const file = autostartFile();
  if (setting === "off") {
    if (process.platform === "linux" && existsSync(file)) {
      run("systemctl", ["--user", "disable", basename(file)]);
    }
    rmSync(file, { force: true });
    return { startsAtLogin: false };
  }
  if (setting !== "on") return { startsAtLogin: existsSync(file) };
  const parts = [process.execPath, at("kit.mjs"), "start"];
  mkdirSync(dirname(file), { recursive: true });
  if (WINDOWS) {
    const line = parts.map((part) => `""${part}""`).join(" ");
    writeFileSync(
      file,
      `\ufeffCreateObject("WScript.Shell").Run "${line}", 0, False\r\n`,
      "utf16le",
    );
  } else if (process.platform === "darwin") {
    writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>app.${BRAND.slug}</string><key>ProgramArguments</key><array>${parts.map((part) => `<string>${xml(part)}</string>`).join("")}</array><key>RunAtLoad</key><true/><key>AbandonProcessGroup</key><true/></dict></plist>\n`,
    );
  } else {
    writeFileSync(
      file,
      `[Unit]\nDescription=${BRAND.name}\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nKillMode=process\nExecStart=${parts.map((part) => `"${part}"`).join(" ")}\n\n[Install]\nWantedBy=default.target\n`,
    );
    run("systemctl", ["--user", "enable", basename(file)]);
  }
  return { startsAtLogin: true };
}

async function status() {
  const state = readState();
  const running = await healthy(state);
  return {
    installed: state.tag,
    running,
    url: serverUrl(state),
    startsAtLogin: existsSync(autostartFile()),
    pluginProblems: running ? brokenPlugins() : [],
    lastUpdate: existsSync(at("last-update.json"))
      ? readJson(at("last-update.json"))
      : null,
  };
}

const HELP = `${BRAND.name} kit

  node kit.mjs check              What this computer has: Node, Git, agents, ports
  node kit.mjs install            Install, start, add plugins and defaults
                                  [--skip <plugin,plugin>] [--port <n>]
                                  [--home <folder>]
  node kit.mjs status             Version, address and problems
  node kit.mjs start | stop
  node kit.mjs agents             Which agents bb can use, and who is signed in
  node kit.mjs agents add <id...>    Add ones found on this computer
  node kit.mjs agents test <id...>   Get a one-word answer from each
  node kit.mjs permissions [accept-edits|auto|full]
                                  Show or set the most any agent may do
  node kit.mjs autostart on|off   Start when you log in
  node kit.mjs watch              Check daily and open a thread for a new release
  node kit.mjs update             Download a new release and show what changed
  node kit.mjs update --apply     Install it: backs up, restarts, undoes on failure
  node kit.mjs bb <command...>    Run the bb command line for this install
`;

async function main() {
  switch (command) {
    case "check":
      return check();
    case "install":
      return install();
    case "status":
      return status();
    case "start":
      return { url: serverUrl(await start()) };
    case "stop":
      await stop();
      return { stopped: true };
    case "autostart":
      return autostart(positionals[1]);
    case "agents":
      if (positionals[1] === "add") return addAgents(positionals.slice(2));
      if (positionals[1] === "test") return testAgents(positionals.slice(2));
      return agents();
    case "permissions":
      return permissions(positionals[1]);
    case "watch":
      return watchReleases();
    case "update":
      return update();
    case "apply-update":
      await applyUpdate();
      return readJson(at("last-update.json"));
    case "announce":
      return announce();
    default:
      process.stdout.write(HELP);
      return null;
  }
}

if (command === "bb") {
  const state = readState();
  const args = process.argv.slice(process.argv.indexOf("bb") + 1);
  const result = spawnSync(
    process.execPath,
    [join(packageRoot(state.tag), "dist", "bb.js"), ...args],
    {
      env: cliEnvironment(state),
      stdio: "inherit",
      windowsHide: true,
    },
  );
  process.exitCode = result.status ?? 1;
} else {
  try {
    const result = await main();
    if (result !== null) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
    process.exitCode = 0;
  } catch (error) {
    say(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
