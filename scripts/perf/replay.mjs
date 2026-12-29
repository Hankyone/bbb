import http from "node:http";
import { performance } from "node:perf_hooks";
import { normalizeRequest } from "./app-traffic.mjs";

const WARMUP_ROUNDS = 2;

function get(agent, url) {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    const request = http.get(
      url,
      { agent, headers: { "accept-encoding": "gzip, deflate, br, zstd" } },
      (response) => {
        let bytes = 0;
        response.on("data", (chunk) => {
          bytes += chunk.length;
        });
        response.once("error", reject);
        response.once("end", () =>
          resolve({
            bytes,
            ms: performance.now() - startedAt,
            status: response.statusCode,
          }),
        );
      },
    );
    request.once("error", reject);
  });
}

export function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[
    Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))
  ];
}

export async function replayRequests({ server, replay, rounds }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const result = {};
  for (const [step, urls] of Object.entries(replay)) {
    if (urls.length === 0) continue;
    for (let round = 0; round < WARMUP_ROUNDS; round += 1) {
      for (const url of urls) await get(agent, url);
    }
    const samples = new Map(urls.map((url) => [url, []]));
    const roundMs = [];
    let bytes = 0;
    const before = await server.snapshot();
    for (let round = 0; round < rounds; round += 1) {
      const startedAt = performance.now();
      bytes = 0;
      for (const url of urls) {
        const response = await get(agent, url);
        if (response.status >= 400) {
          throw new Error(
            `${normalizeRequest("GET", url)} answered ${response.status} on replay`,
          );
        }
        samples.get(url).push(response.ms);
        bytes += response.bytes;
      }
      roundMs.push(performance.now() - startedAt);
    }
    const after = await server.snapshot();
    const slowest = [...samples]
      .map(([url, values]) => ({
        request: normalizeRequest("GET", url),
        medianMs: percentile(values, 0.5),
      }))
      .sort((left, right) => right.medianMs - left.medianMs)
      .slice(0, 5);
    result[step] = {
      requests: urls.length,
      medianMs: percentile(roundMs, 0.5),
      p95Ms: percentile(roundMs, 0.95),
      cpuMs: (after.cpuMs - before.cpuMs) / rounds,
      bytes,
      slowest,
    };
  }
  agent.destroy();
  return result;
}

export async function sweepThreads({ server, threads }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const samples = [];
  let bytes = 0;
  const before = await server.snapshot();
  for (const thread of threads) {
    const base = `${server.url}/api/v1/threads/${thread.id}`;
    const timeline = await get(agent, `${base}/timeline?deferContent=true`);
    const outline = await get(agent, `${base}/conversation-outline?role=user`);
    if (timeline.status !== 200 || outline.status !== 200) {
      throw new Error(
        `the thread sweep got ${timeline.status} and ${outline.status}`,
      );
    }
    samples.push(timeline.ms + outline.ms);
    bytes += timeline.bytes + outline.bytes;
  }
  const after = await server.snapshot();
  agent.destroy();
  return {
    threads: threads.length,
    medianMs: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
    maxMs: Math.max(...samples),
    cpuMs: after.cpuMs - before.cpuMs,
    bytes,
  };
}
