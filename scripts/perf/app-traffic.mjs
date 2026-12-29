import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { writtenByProcesses } from "./isolated-server.mjs";

const STEP_WINDOW_MS = 3_000;
const SETTLE_TIMEOUT_MS = 20_000;
const SEARCH_TEXT = "server";
const REOPEN_CYCLES = 10;
const REOPEN_PAUSE_MS = 400;
const TIMELINE_ROW = "[data-timeline-row-id]";
const DESKTOP = {
  viewport: { width: 1440, height: 900 },
  serviceWorkers: "block",
};

export function normalizeRequest(method, rawUrl) {
  const url = new URL(rawUrl);
  const path = url.pathname
    .replace(/\b[a-z]+_[a-z0-9]{8,}\b/gu, ":id")
    .replace(/-[\w-]{8}(?=\.\w+$)/u, "-:hash")
    .replace(/\/[0-9a-f]{12,}(?=[/.]|$)/gu, "/:hash");
  const query = [...url.searchParams]
    .map(([name, value]) =>
      /^(?:true|false|user)$/u.test(value) ? `${name}=${value}` : name,
    )
    .sort()
    .join("&");
  return `${method} ${path}${query === "" ? "" : `?${query}`}`;
}

export function summarizeRequests(requests) {
  const api = requests.filter((request) => request.api);
  const total = (list, field) =>
    list.reduce((sum, request) => sum + request[field], 0);
  const keys = new Map();
  for (const request of api) {
    keys.set(request.key, (keys.get(request.key) ?? 0) + 1);
  }
  return {
    requests: requests.length,
    apiRequests: api.length,
    repeatedApiRequests: api.length - new Set(api.map((r) => r.url)).size,
    failedRequests: requests.filter((request) => request.failed).length,
    bytes: total(requests, "bytes"),
    apiBytes: total(api, "bytes"),
    byEndpoint: Object.fromEntries(
      [...keys].sort((left, right) => right[1] - left[1]),
    ),
  };
}

export function abandonEarlierDocuments(inFlight, currentDocument, abandon) {
  for (const [requestId, request] of [...inFlight]) {
    if (request.document !== currentDocument) abandon(requestId);
  }
}

async function recordTraffic(page) {
  const session = await page.context().newCDPSession(page);
  await session.send("Network.enable");
  await session.send("Page.enable");
  await session.send("Performance.enable");
  const inFlight = new Map();
  let finished = [];
  let socket = { framesIn: 0, bytesIn: 0, framesOut: 0, bytesOut: 0 };
  const finish = (requestId, patch) => {
    const request = inFlight.get(requestId);
    if (request === undefined) return;
    inFlight.delete(requestId);
    finished.push({ ...request, ...patch });
  };
  session.on("Network.requestWillBeSent", (event) => {
    const { requestId, request, type, loaderId } = event;
    if (type === "WebSocket" || !request.url.startsWith("http")) return;
    inFlight.set(requestId, {
      method: request.method,
      url: request.url,
      key: normalizeRequest(request.method, request.url),
      api: new URL(request.url).pathname.startsWith("/api/"),
      type,
      status: null,
      encoding: null,
      bytes: 0,
      failed: false,
      responded: false,
      document: loaderId,
      startedAt: performance.now(),
    });
  });
  session.on("Network.responseReceived", ({ requestId, response }) => {
    const request = inFlight.get(requestId);
    if (request === undefined) return;
    const encoding = Object.entries(response.headers).find(
      ([name]) => name.toLowerCase() === "content-encoding",
    );
    request.status = response.status;
    request.encoding = encoding?.[1] ?? null;
    request.failed = response.status >= 400;
    request.responded = true;
  });
  session.on("Network.loadingFinished", ({ requestId, encodedDataLength }) =>
    finish(requestId, { bytes: encodedDataLength }),
  );
  session.on("Network.loadingFailed", ({ requestId }) =>
    finish(requestId, { failed: true }),
  );
  session.on("Network.webSocketFrameReceived", ({ response }) => {
    socket.framesIn += 1;
    socket.bytesIn += Buffer.byteLength(response.payloadData);
  });
  session.on("Network.webSocketFrameSent", ({ response }) => {
    socket.framesOut += 1;
    socket.bytesOut += Buffer.byteLength(response.payloadData);
  });
  session.on("Page.frameNavigated", ({ frame }) => {
    if (frame.parentId !== undefined) return;
    abandonEarlierDocuments(inFlight, frame.loaderId, (requestId) => {
      if (inFlight.get(requestId).responded) finish(requestId, {});
      else inFlight.delete(requestId);
    });
  });
  const pageCost = async () => {
    const { metrics } = await session.send("Performance.getMetrics");
    const value = (name) =>
      metrics.find((metric) => metric.name === name)?.value ?? 0;
    return {
      taskMs: value("TaskDuration") * 1_000,
      scriptMs: value("ScriptDuration") * 1_000,
      heapUsed: value("JSHeapUsedSize"),
      nodes: value("Nodes"),
      listeners: value("JSEventListeners"),
    };
  };
  return {
    pageCost,
    async retained() {
      await session.send("HeapProfiler.collectGarbage");
      await session.send("HeapProfiler.collectGarbage");
      const { heapUsed, nodes, listeners } = await pageCost();
      return { heapUsed, nodes, listeners };
    },
    async settle() {
      await delay(STEP_WINDOW_MS);
      const deadline = performance.now() + SETTLE_TIMEOUT_MS;
      const waiting = () =>
        [...inFlight.values()].filter(
          (request) =>
            !request.responded &&
            performance.now() - request.startedAt > STEP_WINDOW_MS / 2,
        );
      while (waiting().length > 0) {
        if (performance.now() > deadline) {
          throw new Error(
            `no answer to ${waiting()
              .map((request) => request.key)
              .join(", ")}`,
          );
        }
        await delay(50);
      }
    },
    take() {
      for (const [requestId, request] of inFlight) {
        if (request.responded) finish(requestId, {});
      }
      const taken = { requests: finished, socket };
      finished = [];
      socket = { framesIn: 0, bytesIn: 0, framesOut: 0, bytesOut: 0 };
      return taken;
    },
  };
}

async function openInApp(page, path) {
  await page.evaluate((target) => {
    window.history.pushState(null, "", target);
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  }, path);
}

export async function launchBrowser(checkout) {
  const require = createRequire(
    join(checkout, "tests/render-invariants/package.json"),
  );
  const { chromium } = require("playwright-core");
  return chromium.launch({
    headless: true,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"],
  });
}

function countSidebarThreads(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll("[data-sidebar-thread-id]")];
    const unique = (list) =>
      new Set(list.map((row) => row.getAttribute("data-sidebar-thread-id")))
        .size;
    return {
      drawn: unique(rows),
      inView: unique(
        rows.filter((row) => {
          const box = row.getBoundingClientRect();
          return (
            box.height > 0 && box.bottom > 0 && box.top < window.innerHeight
          );
        }),
      ),
    };
  });
}

export async function watchStreamedText({
  browser,
  server,
  threadId,
  connectDaemon,
}) {
  const context = await browser.newContext(DESKTOP);
  try {
    const page = await context.newPage();
    const traffic = await recordTraffic(page);
    await page.goto(`${server.url}/threads/${threadId}`);
    await page
      .locator(TIMELINE_ROW)
      .first()
      .waitFor({ timeout: SETTLE_TIMEOUT_MS });
    const daemon = await connectDaemon();
    await traffic.settle();
    const sidebar = await countSidebarThreads(page);
    const countersBefore = await server.counters();
    const serverBefore = await server.snapshot();
    const pageBefore = await traffic.pageCost();
    const { batches, seconds } = await daemon.streamText(
      `bench-text-${server.pid}`,
    );
    const pageAfter = await traffic.pageCost();
    const serverAfter = await server.snapshot();
    const countersAfter = await server.counters();
    return {
      sidebar,
      batches,
      seconds,
      pageTaskMs: pageAfter.taskMs - pageBefore.taskMs,
      pageScriptMs: pageAfter.scriptMs - pageBefore.scriptMs,
      serverCpuMs: serverAfter.cpuMs - serverBefore.cpuMs,
      writtenBytes:
        countersBefore === null
          ? null
          : countersAfter.writtenBytes - countersBefore.writtenBytes,
    };
  } finally {
    await context.close();
  }
}

export async function driveApp({
  browser,
  server,
  threads,
  idleMs,
  connectDaemon,
  streamThreadId,
}) {
  const context = await browser.newContext(DESKTOP);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.name));
  const traffic = await recordTraffic(page);
  const steps = {};
  const replay = {};

  const step = async (name, action, { settle = true } = {}) => {
    const serverBefore = await server.snapshot();
    const pageBefore = await traffic.pageCost();
    await action();
    if (settle) await traffic.settle();
    const serverAfter = await server.snapshot();
    const pageAfter = await traffic.pageCost();
    const { requests, socket } = traffic.take();
    replay[name] = requests
      .filter((request) => request.api && request.method === "GET")
      .filter((request) => !request.failed)
      .map((request) => request.url);
    const reloaded = pageAfter.taskMs < pageBefore.taskMs;
    steps[name] = {
      ...summarizeRequests(requests),
      socket,
      wireBytes: serverAfter.wire.sent - serverBefore.wire.sent,
      serverCpuMs: serverAfter.cpuMs - serverBefore.cpuMs,
      pageTaskMs: pageAfter.taskMs - (reloaded ? 0 : pageBefore.taskMs),
      pageScriptMs: pageAfter.scriptMs - (reloaded ? 0 : pageBefore.scriptMs),
      pageHeapUsed: pageAfter.heapUsed,
      pageNodes: pageAfter.nodes,
    };
  };
  const firstRow = page.locator(TIMELINE_ROW).first();
  const openThread = async (thread) => {
    await openInApp(page, `/threads/${thread.id}`);
    await page.waitForURL((url) => url.pathname.includes(thread.id));
    await firstRow.waitFor({ timeout: SETTLE_TIMEOUT_MS });
  };

  await step("openAppCold", () => page.goto(`${server.url}/`));
  await step("openAppWarm", () => page.goto(`${server.url}/`));
  for (const [size, thread] of Object.entries(threads)) {
    const name = `openThread${size[0].toUpperCase()}${size.slice(1)}`;
    await step(name, () => openThread(thread));
  }
  await step("reopenThreadLarge", () => openThread(threads.large));
  await step("search", async () => {
    await page.keyboard.press("Control+K");
    const input = page.getByPlaceholder("Search title, project, or message…");
    await input.waitFor({ timeout: SETTLE_TIMEOUT_MS });
    await input.pressSequentially(SEARCH_TEXT, { delay: 60 });
    await page.waitForTimeout(400);
  });
  await page.keyboard.press("Escape");
  const openAndCloseLargeThread = async () => {
    await openThread(threads.large);
    await delay(REOPEN_PAUSE_MS);
    await openInApp(page, "/");
    await firstRow.waitFor({ state: "detached" });
    await delay(REOPEN_PAUSE_MS);
  };
  await openAndCloseLargeThread();
  await openAndCloseLargeThread();
  const beforeCycles = await traffic.retained();
  await step("reopenTenTimes", async () => {
    for (let cycle = 0; cycle < REOPEN_CYCLES; cycle += 1) {
      await openAndCloseLargeThread();
    }
  });
  const afterCycles = await traffic.retained();
  delete replay.reopenTenTimes;
  await openThread(threads.large);
  await traffic.settle();
  traffic.take();
  const browserSession = await browser.newBrowserCDPSession();
  const rendererWritten = async () => {
    const { processInfo } = await browserSession.send(
      "SystemInfo.getProcessInfo",
    );
    return writtenByProcesses(
      processInfo
        .filter((process) => process.type === "renderer")
        .map((process) => process.id),
    );
  };
  const rendererBytes = {};
  const watchRenderer = async (name, action) => {
    const before = await rendererWritten();
    await action();
    const after = await rendererWritten();
    rendererBytes[name] = before === null ? null : after - before;
  };
  await watchRenderer("idleWithAppOpen", () =>
    step("idleWithAppOpen", () => delay(idleMs), { settle: false }),
  );
  await openThread({ id: streamThreadId });
  const daemon = await connectDaemon();
  await traffic.settle();
  traffic.take();
  const beforeLiveTurn = await server.counters();
  await watchRenderer("liveTurn", () =>
    step("liveTurn", () => daemon.streamTurn(`bench-turn-${server.pid}`)),
  );
  const afterLiveTurn = await server.counters();
  const finalPage = await traffic.retained();
  const sidebar = await countSidebarThreads(page);
  await context.close();
  delete replay.liveTurn;
  return {
    counters: { beforeLiveTurn, afterLiveTurn },
    steps,
    replay,
    page: finalPage,
    sidebar,
    rendererBytes,
    keptAfterTenReopens: Object.fromEntries(
      Object.entries(afterCycles).map(([name, value]) => [
        name,
        value - beforeCycles[name],
      ]),
    ),
    pageErrors: pageErrors.length,
  };
}
