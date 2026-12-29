import { setTimeout as delay } from "node:timers/promises";

export const LIMITS = {
  busyShare: 0.5,
  observerCallsPerSecond: 20,
  elementsPerSecond: 2,
};

const QUIET_SHARE = 0.2;
const QUIET_SLICES = 2;
const SLICE_MS = 300;
const SETTLE_LIMIT_MS = 8_000;
const SAMPLES = 5;
const SAMPLE_MS = 1_000;
const ANSWER_LIMIT_MS = 6_000;
const FAILED_REQUEST = "Failed to load resource";
const OBSERVER_BURST_LIMIT = 1_000;

export class StuckPageError extends Error {}

function watchObservers(burstLimit) {
  const entries = [];
  const NativeObserver = window.MutationObserver;
  const name = (node) => {
    const element = node.nodeType === 1 ? node : node.parentElement;
    if (!element) return node.nodeName;
    const marks = element
      .getAttributeNames()
      .filter((attribute) => attribute.startsWith("data-"))
      .slice(0, 3);
    return `${element.localName}${marks.map((mark) => `[${mark}]`).join("")}`;
  };
  const describe = (records) => {
    const changes = records.slice(-20).map((record) => {
      const added = [...record.addedNodes].map(name).join(",");
      const removed = [...record.removedNodes].map(name).join(",");
      return `${record.type}${record.attributeName ? ` ${record.attributeName}` : ""} in ${name(record.target)}${added ? ` +${added}` : ""}${removed ? ` -${removed}` : ""}`;
    });
    return [...new Set(changes)].slice(0, 4);
  };
  const creator = () =>
    new Error("observer").stack
      ?.split("\n")
      .map((line) => /(https?:[^\s)]+)/u.exec(line)?.[1])
      .filter(Boolean)
      .at(1) ?? "unknown script";
  window.MutationObserver = class extends NativeObserver {
    constructor(callback) {
      const entry = {
        calls: 0,
        burst: 0,
        burstAt: 0,
        script: creator(),
        changes: [],
        stopped: false,
      };
      entries.push(entry);
      super(function countedCallback(records, observer) {
        entry.calls += 1;
        const now = performance.now();
        if (now - entry.burstAt > 1_000) {
          entry.burstAt = now;
          entry.burst = 0;
        }
        entry.burst += 1;
        if (entry.burst % 50 === 1) entry.changes = describe(records);
        if (entry.burst > burstLimit) {
          entry.stopped = true;
          observer.disconnect();
          return;
        }
        callback.call(observer, records, observer);
      });
    }
  };
  window.__readFreezeCounters = () => ({
    elements: document.getElementsByTagName("*").length,
    observers: entries.map(({ calls, script, changes, stopped }) => ({
      calls,
      script,
      changes,
      stopped,
    })),
  });
}

function answerInTime(promise, ms = ANSWER_LIMIT_MS) {
  return Promise.race([
    promise,
    delay(ms, undefined, { ref: false }).then(() => {
      throw new StuckPageError("the page stopped answering");
    }),
  ]);
}

export async function openWatchedPage(browser, options, prepare) {
  const context = await browser.newContext(options);
  await prepare?.(context);
  await context.addInitScript(watchObservers, OBSERVER_BURST_LIMIT);
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send("Performance.enable");
  let errors = [];
  page.on("pageerror", (error) =>
    errors.push(`${error.name}: ${error.message}`),
  );
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith(FAILED_REQUEST)
    ) {
      errors.push(`console: ${message.text()} ${message.location().url}`);
    }
  });
  const read = () =>
    answerInTime(
      (async () => {
        const { metrics } = await session.send("Performance.getMetrics");
        const value = (name) =>
          metrics.find((metric) => metric.name === name)?.value ?? 0;
        return {
          at: value("Timestamp"),
          busy: value("TaskDuration"),
          ...(await page.evaluate(() => window.__readFreezeCounters())),
        };
      })(),
    );
  const share = (from, to) => (to.busy - from.busy) / (to.at - from.at);
  const sample = async (count) => {
    const samples = [await read()];
    for (let index = 0; index < count; index += 1) {
      await delay(SAMPLE_MS);
      samples.push(await read());
    }
    return samples;
  };
  return {
    page,
    answerInTime,
    async settle() {
      const deadline = Date.now() + SETTLE_LIMIT_MS;
      let before = await read();
      let quiet = 0;
      while (quiet < QUIET_SLICES && Date.now() < deadline) {
        await delay(SLICE_MS);
        const after = await read();
        const calm =
          after.at > before.at &&
          share(before, after) < QUIET_SHARE &&
          after.elements === before.elements;
        quiet = calm ? quiet + 1 : 0;
        before = after;
      }
    },
    watch: () => sample(SAMPLES),
    takeErrors() {
      const taken = errors;
      errors = [];
      return taken;
    },
    async close() {
      await Promise.race([
        context.close().catch(() => {}),
        delay(2_000, undefined, { ref: false }),
      ]);
    },
  };
}

export function judgeSamples(samples, { changing = false } = {}) {
  const first = samples[0];
  const last = samples.at(-1);
  const seconds = last.at - first.at;
  const busyShare = (last.busy - first.busy) / seconds;
  const added = last.elements - first.elements;
  const problems = [];
  if (busyShare > LIMITS.busyShare) {
    problems.push(`busy ${Math.round(busyShare * 100)}% of the time`);
  }
  const growing = samples
    .slice(1)
    .every((sample, index) => sample.elements > samples[index].elements);
  if (!changing && growing && added / seconds > LIMITS.elementsPerSecond) {
    problems.push(
      `keeps adding elements: ${first.elements} to ${last.elements}`,
    );
  }
  let observerCalls = 0;
  for (const [index, observer] of last.observers.entries()) {
    const calls = observer.calls - (first.observers[index]?.calls ?? 0);
    observerCalls = Math.max(observerCalls, calls / seconds);
    const looping =
      observer.stopped ||
      (!changing && calls / seconds > LIMITS.observerCallsPerSecond);
    if (looping) {
      problems.push(
        `change observer loop in ${observer.script}: ${observer.changes.join("; ")}`,
      );
    }
  }
  return { busyShare, added, observerCalls, problems };
}
