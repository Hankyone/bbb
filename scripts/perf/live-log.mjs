import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { percentile } from "./replay.mjs";

const EVENTS = {
  "Slow DB query": "slowQueries",
  "Event loop stalled": "stalls",
  "Slow WAL checkpoint": "slowCheckpoints",
  "Daemon sent nothing within its lease; closing its socket": "lostDaemons",
  "Server listening": "serverStarts",
};

function emptyDay() {
  return {
    threadLoadMs: [],
    threadLoadBytes: [],
    longestStallMs: 0,
    ...Object.fromEntries(Object.values(EVENTS).map((name) => [name, 0])),
  };
}

export function summarizeServerLog(lines) {
  const days = new Map();
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof entry.time !== "number" || typeof entry.msg !== "string") {
      continue;
    }
    const event = EVENTS[entry.msg];
    const load =
      / bb connect thread load |^bb connect thread load /u.test(entry.msg) &&
      /originTtfbMs=([\d.]+).*responseBytes=(\d+)/u.exec(entry.msg);
    if (event === undefined && !load) continue;
    const date = new Date(entry.time).toLocaleDateString("sv");
    const day = days.get(date) ?? emptyDay();
    days.set(date, day);
    if (event !== undefined) day[event] += 1;
    if (event === "stalls") {
      day.longestStallMs = Math.max(day.longestStallMs, entry.maxDelayMs ?? 0);
    }
    if (load) {
      day.threadLoadMs.push(Number(load[1]));
      day.threadLoadBytes.push(Number(load[2]));
    }
  }
  return [...days]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([date, { threadLoadMs, threadLoadBytes, ...counts }]) => ({
      date,
      threadLoads: threadLoadMs.length,
      threadLoadMedianMs: percentile(threadLoadMs, 0.5),
      threadLoadP95Ms: percentile(threadLoadMs, 0.95),
      threadLoadMedianBytes: percentile(threadLoadBytes, 0.5),
      ...counts,
    }));
}

export function readServerLogs(directory) {
  return readdirSync(directory)
    .filter((name) => /^server\.\d+\.log$/u.test(name))
    .flatMap((name) => readFileSync(join(directory, name), "utf8").split("\n"));
}

export function renderHistory(days) {
  const number = (value) => (value === null ? "" : String(Math.round(value)));
  return [
    "| Day | Server starts | Remote thread loads | Median ms | Slowest 5% from, ms | Median bytes | Slow queries | Stalls | Longest stall ms | Slow checkpoints | Lost daemons |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...days.map(
      (day) =>
        `| ${[
          day.date,
          day.serverStarts,
          day.threadLoads,
          number(day.threadLoadMedianMs),
          number(day.threadLoadP95Ms),
          number(day.threadLoadMedianBytes),
          day.slowQueries,
          day.stalls,
          number(day.longestStallMs),
          day.slowCheckpoints,
          day.lostDaemons,
        ].join(" | ")} |`,
    ),
  ].join("\n");
}
