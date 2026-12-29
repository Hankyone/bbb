import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

const CYCLES = 10;
const DELTAS_PER_MESSAGE = 20;
const OUTPUT_LINES = 80;
const BATCH_MS = 100;
const EVENTS_PER_BATCH = 2;
const TEXT_PIECES = 200;
const TEXT_PIECE_MS = 50;
const WORDS =
  "The build finished and every check passed so the next step is to compare the numbers".split(
    " ",
  );

function words(count, seed) {
  return Array.from(
    { length: count },
    (_, index) => WORDS[(seed * 7 + index) % WORDS.length],
  ).join(" ");
}

export function buildTurnEvents({ threadId, turnId }) {
  const base = {
    threadId,
    providerThreadId: "bench-provider-thread",
    scope: { kind: "turn", turnId },
  };
  const events = [{ ...base, type: "turn/started" }];
  const item = (type, value) => events.push({ ...base, type, item: value });
  for (let cycle = 0; cycle < CYCLES; cycle += 1) {
    const id = (kind) => `${turnId}-${kind}-${cycle}`;
    const reasoning = { type: "reasoning", id: id("reasoning"), summary: [] };
    item("item/started", { ...reasoning, content: [] });
    item("item/completed", { ...reasoning, content: [words(60, cycle)] });
    const command = {
      type: "commandExecution",
      id: id("command"),
      command: `pnpm test --shard ${cycle}`,
      cwd: "C:/bench",
      approvalStatus: null,
    };
    const lines = Array.from(
      { length: OUTPUT_LINES },
      (_, line) => `${line} ${words(9, cycle + line)}`,
    );
    item("item/started", { ...command, status: "pending" });
    events.push({
      ...base,
      type: "item/commandExecution/outputDelta",
      itemId: command.id,
      delta: `${lines.slice(0, 20).join("\n")}\n`,
    });
    item("item/completed", {
      ...command,
      status: "completed",
      aggregatedOutput: lines.join("\n"),
      exitCode: 0,
      durationMs: 900,
    });
    const deltas = Array.from(
      { length: DELTAS_PER_MESSAGE },
      (_, index) => `${words(14, cycle + index)} `,
    );
    const message = { type: "agentMessage", id: id("message") };
    item("item/started", { ...message, text: "" });
    for (const delta of deltas) {
      events.push({
        ...base,
        type: "item/agentMessage/delta",
        itemId: message.id,
        delta,
      });
    }
    item("item/completed", { ...message, text: deltas.join("") });
  }
  events.push({ ...base, type: "turn/completed", status: "completed" });
  return events;
}

export function buildTextEvents({ threadId, turnId }) {
  const base = {
    threadId,
    providerThreadId: "bench-provider-thread",
    scope: { kind: "turn", turnId },
  };
  const message = { type: "agentMessage", id: `${turnId}-message` };
  const pieces = Array.from(
    { length: TEXT_PIECES },
    (_, index) => `${words(8, index)}${index % 10 === 9 ? "\n\n" : " "}`,
  );
  return [
    { ...base, type: "turn/started" },
    { ...base, type: "item/started", item: { ...message, text: "" } },
    ...pieces.map((delta) => ({
      ...base,
      type: "item/agentMessage/delta",
      itemId: message.id,
      delta,
    })),
    {
      ...base,
      type: "item/completed",
      item: { ...message, text: pieces.join("") },
    },
    { ...base, type: "turn/completed", status: "completed" },
  ];
}

function protocolVersion(checkout) {
  const source = readFileSync(
    join(checkout, "packages/host-daemon-contract/src/protocol.ts"),
    "utf8",
  );
  const match = /HOST_DAEMON_PROTOCOL_VERSION = (\d+)/u.exec(source);
  if (match === null) throw new Error("no daemon protocol version found");
  return Number(match[1]);
}

export async function connectSimulatedDaemon({
  checkout,
  server,
  dataDir,
  stream,
}) {
  const post = async (path, token, body) => {
    const response = await fetch(`${server.url}/internal${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`${path}: ${response.status} ${await response.text()}`);
    }
    return response.json();
  };
  const secret = readFileSync(join(dataDir, "local-access-token"), "utf8");
  const { enrollKey } = await post(
    "/hosts/enroll-key",
    `bbl_${secret.trim()}`,
    {
      hostId: stream.hostId,
    },
  );
  const { hostKey } = await post("/hosts/enroll", enrollKey, {
    hostId: stream.hostId,
    hostName: "Benchmark machine",
  });
  const { sessionId } = await post("/session/open", hostKey, {
    hostId: stream.hostId,
    instanceId: "bench-instance",
    hostName: "Benchmark machine",
    hasMachineCredential: false,
    platform: "win32",
    dataDir: "C:/bench",
    protocolVersion: protocolVersion(checkout),
    activeThreads: [],
    openThreadWork: [],
  });
  const send = async (events, { perBatch, batchMs }) => {
    const startedAt = performance.now();
    let accepted = 0;
    let batches = 0;
    for (let at = 0; at < events.length; at += perBatch) {
      const dueAt = startedAt + batches * batchMs;
      await delay(Math.max(0, dueAt - performance.now()));
      const response = await post("/session/events", hostKey, {
        sessionId,
        eventGroups: [
          {
            threadId: stream.threadId,
            events: events.slice(at, at + perBatch),
          },
        ],
      });
      accepted += response.acceptedEvents.length;
      batches += 1;
    }
    if (accepted !== events.length) {
      throw new Error(`the server kept ${accepted} of ${events.length} events`);
    }
    return {
      events: events.length,
      batches,
      seconds: (performance.now() - startedAt) / 1_000,
    };
  };
  const { threadId } = stream;
  return {
    streamTurn: (turnId) =>
      send(buildTurnEvents({ threadId, turnId }), {
        perBatch: EVENTS_PER_BATCH,
        batchMs: BATCH_MS,
      }),
    streamText: (turnId) =>
      send(buildTextEvents({ threadId, turnId }), {
        perBatch: 1,
        batchMs: TEXT_PIECE_MS,
      }),
  };
}
