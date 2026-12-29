#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openDatabase, pickSweepThreads } from "./isolated-database.mjs";
import { startIsolatedServer } from "./isolated-server.mjs";
import { connectSimulatedDaemon } from "./live-turn.mjs";
import {
  judgeSamples,
  openWatchedPage,
  StuckPageError,
} from "./page-watch.mjs";
import { buildPrivatePlugins, openWorkspace } from "./workspace.mjs";

const REPOSITORY = resolve(import.meta.dirname, "../..");
const FIND_LIMIT_MS = 15_000;
const TIMELINE_ROW = "[data-timeline-row-id]";
const SIDEBAR_THREAD = "[data-sidebar-thread-id]";
const PROJECT_CONTROL = "[data-promptbox-project-control]";
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, serviceWorkers: "block" },
  phone: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  },
};
const SCREEN_ONLY_PLUGINS = ["always-on", "orchestra", "usage"];
const PLUGIN_LIST_ELEMENT = "bb-plugin-list";
const LARGE_ICON = 'img[data-t3-project-icon][src^="/api/"]';
const LARGE_ICON_BYTES = 12 * 1024;
const RECAP_STATES = ["needs_you", "look", "waiting", "done"];

const HELP = `Open real pages in a hidden browser and fail if one freezes, loops or logs an error.

  node scripts/perf/page-freeze-check.mjs --golden <dir with bb.db>

It uses the same scrubbed private copy of the database as bench.mjs, on a server
that can only talk to itself. Home, settings, plugins, New thread with a project
picked, the sidebar with its groups opened and closed, a running turn, and a
varied set of real threads are opened at desktop and phone size. After a page
settles it is watched for 5 seconds. It fails when it is busy over half the time,
adds elements every second, runs a change observer in a loop, stops answering, or
logs an error. Requests that fail do not count, because no machine is connected.
Project icons and recaps are made up, because they are not in bb.db. Plugins that
reach the outside world (${SCREEN_ONLY_PLUGINS.join(", ")}) run their screen part only.

  --checkout <dir>   Checkout to check (default: this one). Build it first:
                     pnpm exec turbo run build --filter=bb-app
  --threads <n>      How many threads to open at each size (default 44)
  --pages <n>        Pages watched at the same time at each size (default 8)
  --prepared <dir>   Working copy kept between runs (default: golden-work next to
                     the golden directory)
  --work <dir>       Folder for the temporary server (default: the system temp folder)
  --out <file>       Also write every measurement as JSON
  --pictures <dir>   Save a picture of every page. They show private threads
  --keep             Keep the temporary folder and the server log
`;

const log = (message) => process.stderr.write(`[freeze] ${message}\n`);

export function pickVariedThreads(db, count) {
  const visible =
    "t.deleted_at is null and t.storage_deleted_at is null and t.visibility = 'visible'";
  const groups = {
    longest: `select t.id from events e join threads t on t.id = e.thread_id
      where ${visible} group by t.id order by count(*) desc limit 5`,
    "most nested": `select t.id from threads t join threads c on c.parent_thread_id = t.id
      where ${visible} and c.deleted_at is null and c.archived_at is null
      group by t.id order by count(*) desc limit 5`,
    nested: `select t.id from threads t where ${visible} and t.archived_at is null
      and t.parent_thread_id is not null order by t.created_at desc limit 3`,
    "with attachments": `select t.id from project_attachment_threads a
      join threads t on t.id = a.thread_id where ${visible}
      group by t.id order by count(*) desc limit 4`,
    "with file changes": `select t.id from events e join threads t on t.id = e.thread_id
      where ${visible} and e.item_kind = 'fileChange'
      group by t.id order by count(*) desc limit 4`,
    "with images": `select t.id from events e join threads t on t.id = e.thread_id
      where ${visible} and e.item_kind in ('imageView', 'imageGeneration')
      group by t.id order by count(*) desc limit 3`,
    archived: `select t.id from threads t where ${visible} and t.archived_at is not null
      order by t.archived_at desc limit 4`,
    failed: `select t.id from threads t where ${visible} and t.status = 'error'
      order by t.updated_at desc limit 2`,
    "one per project": `select t.id from threads t where ${visible} and t.archived_at is null
      group by t.project_id limit 8`,
  };
  const picked = new Map();
  for (const [kind, query] of Object.entries(groups)) {
    for (const { id } of db.prepare(query).all()) {
      if (!picked.has(id)) picked.set(id, kind);
    }
  }
  const rows = db
    .prepare(
      `select t.id, count(*) as events from events e join threads t on t.id = e.thread_id
       where ${visible} group by t.id`,
    )
    .all()
    .filter(({ id }) => !picked.has(id));
  const missing = Math.min(rows.length, count - picked.size);
  if (missing > 0) {
    for (const { id } of pickSweepThreads(rows, missing)) {
      picked.set(id, "any size");
    }
  }
  return [...picked].slice(0, count).map(([id, kind]) => ({ id, kind }));
}

function allowRecaps(db) {
  const now = Date.now();
  db.prepare("update plugins set enabled = 1 where id = 'bb-recap'").run();
  db.prepare(
    "update user_plugin_choices set enabled = 1 where plugin_id = 'bb-recap'",
  ).run();
  db.prepare(
    "insert or replace into plugin_kv (plugin_id, key, value, updated_at) values ('bb-recap', 'settings', ?, ?)",
  ).run(JSON.stringify({ auto: false }), now);
}

function addMadeUpRecaps({ checkout, dataDir, threads }) {
  const db = openDatabase(checkout, join(dataDir, "plugins/bb-recap/data.db"));
  try {
    const columns = new Set(
      db
        .prepare("select name from pragma_table_info('recaps')")
        .all()
        .map(({ name }) => name),
    );
    db.transaction(() => {
      threads.forEach(({ id }, index) => {
        const row = {
          id: `freeze-check-${id}`,
          thread_id: id,
          summary: "Made-up recap for the freeze check.",
          automatic: 1,
          generated_at: Date.now(),
          turns: 3,
          model: "none/none",
          suppressed: 0,
          status_state: RECAP_STATES[index % RECAP_STATES.length],
          status_phrase: "Made-up status for this thread",
        };
        const names = Object.keys(row).filter((name) => columns.has(name));
        db.prepare(
          `insert or replace into recaps (${names.join(", ")}) values (${names.map(() => "?").join(", ")})`,
        ).run(...names.map((name) => row[name]));
      });
    })();
  } finally {
    db.close();
  }
}

function addLargeIcons({ checkout, dataDir, sources }) {
  const padding = `<desc>${"x".repeat(LARGE_ICON_BYTES)}</desc>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">${padding}<rect width="8" height="8" fill="teal"/></svg>`;
  const icon = JSON.stringify({
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
    svgData: null,
    kind: "favicon",
  });
  const db = openDatabase(checkout, join(dataDir, "plugins/t3sidebar/data.db"));
  try {
    const add = db.prepare(
      "insert or replace into found_project_icons (source_key, value) values (?, ?)",
    );
    db.transaction(() => {
      for (const { hostId, path } of sources) {
        add.run(`${hostId}\n${path.trim()}`, icon);
      }
    })();
  } finally {
    db.close();
  }
}

async function addSmallIcon({ url, projectId }) {
  const response = await fetch(
    `${url}/api/v1/plugins/t3sidebar/rpc/setProjectIcon`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId,
        icon: { type: "emoji", value: "🧪" },
      }),
    },
  );
  const body = await response.json();
  if (!response.ok || body.ok === false) {
    throw new Error(`could not set a project icon: ${JSON.stringify(body)}`);
  }
}

function screenOnlyPlugins(checkout) {
  const bundles = new Map(
    SCREEN_ONLY_PLUGINS.map((id) => {
      const dist = join(
        checkout,
        `customizations/plugins/bb-plugin-${id}/dist`,
      );
      const { sdkMajor, sdkVersion, runtimeSlots } = JSON.parse(
        readFileSync(join(dist, "app.meta.json"), "utf8"),
      );
      const address = `/api/v1/plugin-app-assets/screen-only-${id}`;
      const bundle = {
        jsUrl: `${address}/app.js`,
        cssUrl: `${address}/app.css`,
        jsBytes: readFileSync(join(dist, "app.js")).length,
        hash: `screen-only-${id}`,
        sdkMajor,
        sdkVersion,
        compatible: true,
        runtimeSlots,
        staticChunkUrls: [],
        lazyChunkUrls: [],
        lazyRuntimeSlots: [],
      };
      return [id, { dist, bundle }];
    }),
  );
  const loaded = new Set();
  const withoutTag = async (route) => {
    const headers = { ...route.request().headers() };
    delete headers["if-none-match"];
    return route.fetch({ headers }).catch(() => null);
  };
  const prepare = async (context) => {
    await context.addInitScript((id) => {
      const find = Document.prototype.getElementById;
      Document.prototype.getElementById = function (wanted) {
        return wanted === id ? null : find.call(this, wanted);
      };
    }, PLUGIN_LIST_ELEMENT);
    await context.route("**/api/v1/plugins/shell-summary", async (route) => {
      const response = await withoutTag(route);
      if (response === null) return;
      const body = await response.json();
      for (const plugin of body.plugins) {
        const screen = bundles.get(plugin.id);
        if (screen === undefined) continue;
        plugin.enabled = true;
        plugin.status = "running";
        plugin.app = { hasApp: true, bundle: screen.bundle };
      }
      await route.fulfill({ response, json: body });
    });
    await context.route(
      "**/api/v1/plugin-app-assets/screen-only-*/*",
      async (route) => {
        const [folder, file] = new URL(route.request().url()).pathname
          .split("/")
          .slice(-2);
        const id = folder.replace("screen-only-", "");
        loaded.add(id);
        const { dist } = bundles.get(id);
        await route.fulfill({ path: join(dist, file) });
      },
    );
  };
  return {
    prepare,
    missing: () => SCREEN_ONLY_PLUGINS.filter((id) => !loaded.has(id)),
  };
}

async function goInApp(page, path) {
  await page.evaluate((target) => {
    window.history.pushState(null, "", target);
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  }, path);
}

const appears = (locator) =>
  locator.first().waitFor({ state: "visible", timeout: FIND_LIMIT_MS });

async function openNewThreadWithProject(page) {
  await goInApp(page, "/");
  const control = page.locator(PROJECT_CONTROL).first();
  await appears(control);
  await control.click();
  const options = page
    .locator('[aria-label="Project"] [cmdk-item]')
    .filter({ has: page.locator(LARGE_ICON) });
  await appears(options);
  await options.last().click();
  await appears(page.locator(`${PROJECT_CONTROL} ${LARGE_ICON}`));
}

async function toggleSidebarGroups(page, size) {
  await goInApp(page, "/");
  if (size === "phone") {
    const trigger = page.locator('[data-sidebar="trigger"]').first();
    await appears(trigger);
    await trigger.click();
  }
  await appears(page.locator(SIDEBAR_THREAD));
  const toggles = page.locator(
    '[data-sidebar="panel"] button[aria-expanded]:not([aria-haspopup])',
  );
  const count = Math.min(12, await toggles.count());
  for (let index = 0; index < count; index += 1) {
    const toggle = toggles.nth(index);
    if (!(await toggle.isVisible())) continue;
    for (let press = 0; press < 2; press += 1) {
      await toggle.click({ timeout: FIND_LIMIT_MS });
      await page.waitForTimeout(150);
    }
  }
  for (let index = 0; index < Math.min(4, await toggles.count()); index += 1) {
    if (await toggles.nth(index).isVisible()) await toggles.nth(index).click();
  }
  if (count === 0) throw new Error("the sidebar has no groups to open");
}

function listSteps(threads, size) {
  const page = (name, path) => ({
    name,
    open: (watched) => goInApp(watched.page, path),
  });
  return [
    page("home", "/"),
    page("settings", "/settings"),
    page("plugins", "/plugins"),
    {
      name: "New thread with a project",
      open: ({ page: target }) => openNewThreadWithProject(target),
    },
    {
      name: "sidebar groups",
      open: ({ page: target }) => toggleSidebarGroups(target, size),
    },
    ...threads.map(({ id, kind }) => ({
      name: `thread ${id} (${kind})`,
      async open({ page: target }) {
        await goInApp(target, `/threads/${id}`);
        await target.waitForURL((url) => url.pathname.includes(id));
        await appears(target.locator(TIMELINE_ROW));
      },
    })),
  ];
}

function describeFailure(error) {
  return error instanceof StuckPageError
    ? error.message
    : `could not open it: ${String(error.message).split("\n")[0]}`;
}

async function savePicture({ page, answerInTime }, directory, name) {
  if (directory === undefined) return;
  const file = `${name.replaceAll(/[^\w-]+/gu, "-")}.png`;
  await answerInTime(page.screenshot({ path: join(directory, file) }));
}

async function judgePage(watched) {
  await watched.settle();
  const first = judgeSamples(await watched.watch());
  if (first.problems.length === 0) return first;
  await watched.settle();
  const second = judgeSamples(await watched.watch());
  return { ...second, slowToSettle: first.problems };
}

async function runSteps({
  openPage,
  pictures,
  url,
  size,
  steps,
  pages,
  results,
}) {
  const queue = [...steps];
  const worker = async () => {
    let watched = null;
    let before = "a fresh page";
    const open = async () => {
      watched = await openPage(size);
      await watched.page.goto(url);
      await watched.settle();
      before = "a fresh page";
    };
    for (let step = queue.shift(); step; step = queue.shift()) {
      const result = { size, name: step.name, before, problems: [] };
      try {
        if (watched === null) await open();
        await watched.answerInTime(step.open(watched), 60_000);
        Object.assign(result, await judgePage(watched));
        before = step.name;
        await savePicture(watched, pictures, `${size} ${step.name}`);
      } catch (error) {
        result.problems.push(describeFailure(error));
        if (watched !== null && !(error instanceof StuckPageError)) {
          const judged = await judgePage(watched).catch(() => null);
          result.problems.push(...(judged?.problems ?? []));
        }
      }
      if (watched !== null) {
        result.problems.push(...new Set(watched.takeErrors()));
      }
      results.push(result);
      if (result.problems.length > 0) {
        await watched?.close();
        watched = null;
      }
    }
    await watched?.close();
  };
  await Promise.all(Array.from({ length: pages }, worker));
}

async function watchRunningTurn({
  openPage,
  checkout,
  server,
  dataDir,
  stream,
  results,
}) {
  const views = await Promise.all(
    Object.keys(SIZES).flatMap((size) =>
      ["/", `/threads/${stream.threadId}`].map(async (path) => {
        const watched = await openPage(size);
        await watched.page.goto(`${server.url}${path}`);
        await watched.settle();
        return {
          size,
          name: path === "/" ? "home" : "its own page",
          watched,
        };
      }),
    ),
  );
  const daemon = await connectSimulatedDaemon({
    checkout,
    server,
    dataDir,
    stream,
  });
  const watchAll = (label, options) =>
    Promise.all(
      views.map(async ({ size, name, watched }) => {
        const result = { size, name: `${label}: ${name}`, problems: [] };
        try {
          const judged = options.changing
            ? judgeSamples(await watched.watch(), options)
            : await judgePage(watched);
          Object.assign(result, judged);
        } catch (error) {
          result.problems.push(describeFailure(error));
        }
        result.problems.push(...new Set(watched.takeErrors()));
        results.push(result);
      }),
    );
  const turn = daemon.streamText(`freeze-check-${server.pid}`);
  await Promise.all([watchAll("running turn", { changing: true }), turn]);
  await watchAll("after the turn", { changing: false });
  await Promise.all(views.map(({ watched }) => watched.close()));
}

async function launchBrowserServer(checkout) {
  const require = createRequire(
    join(checkout, "tests/render-invariants/package.json"),
  );
  const { chromium } = require("playwright-core");
  const browserServer = await chromium.launchServer({
    headless: true,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"],
  });
  return {
    browser: await chromium.connect(browserServer.wsEndpoint()),
    stop: () => browserServer.kill(),
  };
}

function report(results, seconds) {
  const failed = results.filter(({ problems }) => problems.length > 0);
  for (const { size, name, before, problems } of failed) {
    process.stdout.write(`\nFAILED ${size}, ${name}\n`);
    if (before !== undefined)
      process.stdout.write(`  opened after ${before}\n`);
    for (const problem of problems) {
      process.stdout.write(`  ${problem.slice(0, 600)}\n`);
    }
  }
  const slow = results.filter(
    ({ problems, slowToSettle }) => slowToSettle && problems.length === 0,
  );
  for (const { size, name, slowToSettle } of slow) {
    process.stdout.write(
      `slow to settle, then fine: ${size}, ${name}: ${slowToSettle.join("; ").slice(0, 300)}\n`,
    );
  }
  const measured = results.filter(({ busyShare }) => busyShare !== undefined);
  const top = (field, format) =>
    [...measured]
      .sort((left, right) => right[field] - left[field])
      .slice(0, 3)
      .map((result) => `${format(result[field])} ${result.size} ${result.name}`)
      .join("; ");
  process.stdout.write(
    `\n${results.length} pages watched in ${Math.round(seconds)} s, ${failed.length} failed\n` +
      `Busiest: ${top("busyShare", (value) => `${Math.round(value * 100)}%`)}\n` +
      `Most observer calls a second: ${top("observerCalls", (value) => value.toFixed(1))}\n`,
  );
  return failed.length === 0;
}

async function check(options) {
  const startedAt = Date.now();
  const elapsed = () => (Date.now() - startedAt) / 1_000;
  const checkout = resolve(options.checkout ?? REPOSITORY);
  const golden = resolve(options.golden);
  const prepared = resolve(
    options.prepared ?? join(dirname(golden), "golden-work"),
  );
  const pages = Number(options.pages ?? 8);
  const work = join(
    resolve(options.work ?? tmpdir()),
    `bb-freeze-${process.pid}`,
  );
  const homeDir = join(work, "home");
  const logPath = join(work, "server.log");
  const workspace = await openWorkspace({
    checkout,
    golden,
    root: prepared,
    log,
  });
  const { dataDir, meta } = workspace;
  let server = null;
  let chrome = null;
  try {
    await mkdir(homeDir, { recursive: true });
    const toolchain = `${prepared}-toolchain`;
    buildPrivatePlugins(checkout, toolchain);
    log(`${elapsed().toFixed(0)} s: private plugins built`);
    await workspace.startFromPrepared(toolchain);
    const { threads, projectIds, sources } = workspace.editDatabase((db) => {
      allowRecaps(db);
      return {
        threads: pickVariedThreads(db, Number(options.threads ?? 44)),
        projectIds: db
          .prepare("select id from projects where deleted_at is null")
          .all()
          .map(({ id }) => id),
        sources: db
          .prepare(
            "select host_id as hostId, path from project_sources where host_id is not null and path is not null",
          )
          .all(),
      };
    });
    log(`${elapsed().toFixed(0)} s: ${threads.length} threads picked`);
    server = await startIsolatedServer({
      checkout,
      dataDir,
      homeDir,
      logPath,
      allowedPluginIds: ["bb-recap"],
    });
    addMadeUpRecaps({ checkout, dataDir, threads });
    addLargeIcons({ checkout, dataDir, sources });
    for (const [index, projectId] of projectIds.entries()) {
      if (index % 3 === 2) await addSmallIcon({ url: server.url, projectId });
    }
    log(
      `${elapsed().toFixed(0)} s: server ready, ${server.running.length} plugins on`,
    );
    chrome = await launchBrowserServer(checkout);
    const { browser } = chrome;
    const screens = screenOnlyPlugins(checkout);
    const openPage = (size) =>
      openWatchedPage(browser, SIZES[size], screens.prepare);
    const results = [];
    await Promise.all([
      watchRunningTurn({
        openPage,
        checkout,
        server,
        dataDir,
        stream: meta.listedStream,
        results,
      }),
      ...Object.keys(SIZES).map((size) =>
        runSteps({
          openPage,
          pictures: options.pictures,
          url: server.url,
          size,
          steps: listSteps(threads, size),
          pages,
          results,
        }),
      ),
    ]);
    if (screens.missing().length > 0) {
      throw new Error(`never loaded: ${screens.missing().join(", ")}`);
    }
    if (options.out !== undefined) {
      await writeFile(options.out, `${JSON.stringify(results, null, 2)}\n`);
    }
    if (!report(results, elapsed())) process.exitCode = 1;
  } finally {
    await chrome?.stop();
    await server?.stop();
    workspace.release();
    if (options.keep === true) log(`Kept ${work}`);
    else await rm(work, { recursive: true, force: true, maxRetries: 10 });
  }
}

const { values } = parseArgs({
  options: {
    checkout: { type: "string" },
    golden: { type: "string" },
    help: { type: "boolean", short: "h" },
    keep: { type: "boolean" },
    out: { type: "string" },
    pages: { type: "string" },
    pictures: { type: "string" },
    prepared: { type: "string" },
    threads: { type: "string" },
    work: { type: "string" },
  },
});
if (values.help || values.golden === undefined) {
  process.stdout.write(HELP);
  process.exitCode = values.help ? 0 : 2;
} else {
  await check(values);
}
