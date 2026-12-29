import dgram from "node:dgram";
import http from "node:http";
import net from "node:net";
import { performance } from "node:perf_hooks";
import v8 from "node:v8";
import vm from "node:vm";
import { isMainThread } from "node:worker_threads";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const allowedPort = Number(process.env.BB_BENCH_ALLOWED_PORT);
if (!Number.isInteger(allowedPort) || allowedPort <= 0) {
  throw new Error("server-guard needs BB_BENCH_ALLOWED_PORT");
}

const blocked = new Map();
const ownClientPorts = new Set();
const sockets = new Set();
const closedBytes = { sent: 0, received: 0 };

function noteBlocked(target) {
  blocked.set(target, (blocked.get(target) ?? 0) + 1);
}

function connectTarget(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "object" && first !== null) {
    if (first.path !== undefined && first.port === undefined) {
      return { pipe: first.path };
    }
    return { host: first.host ?? "localhost", port: Number(first.port) };
  }
  if (typeof first === "string" && !/^\d+$/u.test(first)) {
    return { pipe: first };
  }
  return {
    host: typeof args[1] === "string" ? args[1] : "localhost",
    port: Number(first),
  };
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const target = connectTarget(args);
  if (target.pipe !== undefined) return originalConnect.apply(this, args);
  if (LOOPBACK.has(target.host) && target.port === allowedPort) {
    this.once("connect", () => ownClientPorts.add(this.localPort));
    return originalConnect.apply(this, args);
  }
  noteBlocked(`${target.host}:${target.port}`);
  process.nextTick(() =>
    this.destroy(
      Object.assign(new Error("blocked by the benchmark network guard"), {
        code: "ECONNREFUSED",
      }),
    ),
  );
  return this;
};

dgram.Socket.prototype.send = function guardedSend(...args) {
  const callback = args.at(-1);
  noteBlocked("udp");
  if (typeof callback === "function") process.nextTick(callback, null, 0);
};

const originalListen = net.Server.prototype.listen;
net.Server.prototype.listen = function guardedListen(...args) {
  const first = args[0];
  const host =
    typeof first === "object" && first !== null ? first.host : args[1];
  const pipe =
    typeof first === "string" ||
    (typeof first === "object" && first !== null && first.path !== undefined);
  if (!pipe && !LOOPBACK.has(host)) {
    noteBlocked(`listen ${String(host)}`);
    throw new Error("the benchmark server may only listen on loopback");
  }
  return originalListen.apply(this, args);
};

const originalEmit = http.Server.prototype.emit;
http.Server.prototype.emit = function countedEmit(event, ...args) {
  if (event === "connection") {
    const socket = args[0];
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      if (ownClientPorts.delete(socket.remotePort)) return;
      closedBytes.sent += socket.bytesWritten;
      closedBytes.received += socket.bytesRead;
    });
  }
  return originalEmit.call(this, event, ...args);
};

function wireBytes() {
  const total = { ...closedBytes };
  for (const socket of sockets) {
    if (ownClientPorts.has(socket.remotePort)) continue;
    total.sent += socket.bytesWritten;
    total.received += socket.bytesRead;
  }
  return total;
}

let collectGarbage = null;
function forceGc() {
  if (collectGarbage === null) {
    v8.setFlagsFromString("--expose-gc");
    collectGarbage = vm.runInNewContext("gc");
  }
  collectGarbage();
  collectGarbage();
}

function snapshot() {
  const cpu = process.cpuUsage();
  const memory = process.memoryUsage();
  return {
    at: performance.now(),
    cpuMs: (cpu.user + cpu.system) / 1_000,
    heapUsed: memory.heapUsed,
    heapTotal: memory.heapTotal,
    external: memory.external,
    rss: memory.rss,
    wire: wireBytes(),
    blocked: Object.fromEntries(blocked),
  };
}

if (isMainThread && typeof process.send === "function") {
  process.on("message", (message) => {
    if (message?.bbBench !== "snapshot") return;
    if (message.gc === true) forceGc();
    process.send({ bbBench: message.id, value: snapshot() });
  });
  process.channel?.unref();
}
