const MB = 1024 * 1024;
const KB = 1024;

const STEP_LABELS = {
  openAppCold: "open app, empty cache",
  openAppWarm: "open app again",
  openThreadSmall: "open small thread",
  openThreadMedium: "open medium thread",
  openThreadLarge: "open large thread",
  openThreadVeryLarge: "open very large thread",
  reopenThreadLarge: "reopen large thread",
  search: "search threads",
  idleWithAppOpen: "app open, idle",
  liveTurn: "watch a live turn",
  reopenTenTimes: "open and close a large thread ten times",
};

export function flattenRun(run) {
  const flat = {};
  const add = (name, unit, value) => {
    if (typeof value === "number" && Number.isFinite(value)) {
      flat[name] = { unit, value };
    }
  };
  add("startup: answers requests", "ms", run.startup.healthyMs);
  add("startup: plugins ready", "ms", run.startup.pluginsMs);
  add("startup: CPU", "ms", run.startup.cpuMs);
  add("disk: database after workload", "MB", run.databaseBytes / MB);
  add("disk: WAL after workload", "MB", run.walBytes / MB);
  for (const [name, label] of [
    ["startup", "during startup"],
    ["idlePerMinute", "idle, no app, per minute"],
    ["appWorkload", "during the app workload"],
    ["liveTurn", "during a live turn"],
    ["threadSweep", "during replay and the 60-thread sweep"],
  ]) {
    add(`disk: server wrote ${label}`, "KB", run.writtenBytes?.[name] / KB);
  }
  for (const [name, label] of [
    ["afterStartup", "after startup"],
    ["afterWorkload", "after workload"],
  ]) {
    const memory = run.memory[name];
    add(`server ${label}: private memory`, "MB", memory.privateBytes / MB);
    add(`server ${label}: working set`, "MB", memory.workingSet / MB);
    add(`server ${label}: heap used after GC`, "MB", memory.liveHeap / MB);
  }
  add("server idle, no app: CPU per minute", "ms", run.idleCpuMsPerMinute);
  add("app workload: server CPU", "ms", run.workloadCpuMs);
  add("app: JS heap after workload", "MB", run.app.page.heapUsed / MB);
  for (const [name, bytes] of Object.entries(run.app.rendererBytes ?? {})) {
    add(
      `${STEP_LABELS[name]}: page process sent to other browser processes`,
      "KB",
      bytes === null ? null : bytes / KB,
    );
  }
  const kept = run.app.keptAfterTenReopens;
  add("app: heap kept after ten open/close cycles", "MB", kept?.heapUsed / MB);
  add("app: DOM nodes kept after ten open/close cycles", "", kept?.nodes);
  add("app: listeners kept after ten open/close cycles", "", kept?.listeners);
  for (const [name, step] of Object.entries(run.app.steps)) {
    const label = STEP_LABELS[name] ?? name;
    add(`${label}: requests`, "", step.requests);
    add(`${label}: API requests`, "", step.apiRequests);
    add(`${label}: downloaded`, "KB", step.bytes / KB);
    add(`${label}: API downloaded`, "KB", step.apiBytes / KB);
    add(`${label}: server sent, all`, "KB", step.wireBytes / KB);
    add(`${label}: socket received`, "KB", step.socket.bytesIn / KB);
    add(`${label}: server CPU`, "ms", step.serverCpuMs);
    add(`${label}: page CPU`, "ms", step.pageTaskMs);
  }
  for (const [name, step] of Object.entries(run.replay)) {
    const label = STEP_LABELS[name] ?? name;
    add(`${label}: replayed GETs, time`, "ms", step.medianMs);
    add(`${label}: replayed GETs, server CPU`, "ms", step.cpuMs);
  }
  const text = run.streamedText;
  if (text !== undefined) {
    const label = "stream one reply, 20 pieces a second for 10 s";
    add(`${label}: page CPU`, "ms", text.pageTaskMs);
    add(`${label}: page script`, "ms", text.pageScriptMs);
    add(`${label}: server CPU`, "ms", text.serverCpuMs);
    add(`disk: server wrote, ${label}`, "KB", text.writtenBytes / KB);
  }
  const sweep = `first open of ${run.sweep.threads} threads`;
  add(`${sweep}: median time`, "ms", run.sweep.medianMs);
  add(`${sweep}: slowest 5% from`, "ms", run.sweep.p95Ms);
  add(`${sweep}: server CPU`, "ms", run.sweep.cpuMs);
  add(`${sweep}: downloaded`, "KB", run.sweep.bytes / KB);
  add("boot JavaScript, raw", "KB", run.bundle.bootJsBytes / KB);
  add("boot JavaScript, brotli", "KB", run.bundle.bootJsBrotliBytes / KB);
  add("boot CSS, raw", "KB", run.bundle.cssBytes / KB);
  add("boot CSS, brotli", "KB", run.bundle.cssBrotliBytes / KB);
  return flat;
}

export function summarizeRuns(runs) {
  const flat = runs.map(flattenRun);
  const names = new Set(flat.flatMap((run) => Object.keys(run)));
  return Object.fromEntries(
    [...names].map((name) => {
      const present = flat.filter((run) => run[name] !== undefined);
      const values = present
        .map((run) => run[name].value)
        .sort((left, right) => left - right);
      const middle = Math.floor(values.length / 2);
      const median =
        values.length % 2 === 1
          ? values[middle]
          : (values[middle - 1] + values[middle]) / 2;
      return [
        name,
        {
          unit: present[0][name].unit,
          median,
          min: values[0],
          max: values.at(-1),
          samples: values.length,
        },
      ];
    }),
  );
}

export function chanceOfNoOverlap(left, right) {
  let arrangements = 1;
  for (let index = 1; index <= right; index += 1) {
    arrangements = (arrangements * (left + index)) / index;
  }
  return Math.min(1, 2 / arrangements);
}

export function compareMetrics(before, after) {
  return Object.keys(before)
    .filter((name) => after[name] !== undefined)
    .map((name) => {
      const left = before[name];
      const right = after[name];
      const separate = right.max < left.min || right.min > left.max;
      const changed = separate && left.median !== right.median;
      const change =
        left.median === 0 ? null : (right.median - left.median) / left.median;
      return {
        name,
        unit: left.unit,
        before: left,
        after: right,
        change,
        verdict: !changed
          ? "same"
          : right.median < left.median
            ? "better"
            : "worse",
      };
    });
}

function format(value) {
  if (value === 0) return "0";
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1);
}

function cell(metric) {
  const spread =
    metric.max === metric.min
      ? ""
      : ` (${format(metric.min)} to ${format(metric.max)})`;
  return `${format(metric.median)}${metric.unit === "" ? "" : ` ${metric.unit}`}${spread}`;
}

export function renderComparison(before, after, { all = false } = {}) {
  const rows = compareMetrics(before.metrics, after.metrics).filter(
    (row) => all || row.verdict !== "same",
  );
  const lines = [
    `Before: ${before.commit} (${before.runs.length} runs). After: ${after.commit} (${after.runs.length} runs).`,
    "Median, with the lowest and highest run in brackets. A change counts only when the two ranges do not overlap.",
    `With this many runs, about 1 in ${Math.round(1 / chanceOfNoOverlap(before.runs.length, after.runs.length))} metrics that did not change will still look changed by luck.`,
    "",
    "| Metric | Before | After | Change | Times better | Verdict |",
    "|---|---|---|---|---|---|",
  ];
  for (const row of rows) {
    const change =
      row.change === null
        ? ""
        : `${row.change > 0 ? "+" : ""}${(row.change * 100).toFixed(0)}%`;
    const ratio =
      row.verdict !== "same" && row.after.median > 0 && row.before.median > 0
        ? `${(row.before.median / row.after.median).toFixed(2)}x`
        : "";
    lines.push(
      `| ${row.name} | ${cell(row.before)} | ${cell(row.after)} | ${change} | ${ratio} | ${row.verdict} |`,
    );
  }
  return lines.join("\n");
}

export function renderSummary(result) {
  return [
    `Commit ${result.commit}, ${result.runs.length} runs. Median, with the lowest and highest run in brackets.`,
    "",
    "| Metric | Result |",
    "|---|---|",
    ...Object.entries(result.metrics).map(
      ([name, metric]) => `| ${name} | ${cell(metric)} |`,
    ),
  ].join("\n");
}
