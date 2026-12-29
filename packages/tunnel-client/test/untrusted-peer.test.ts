import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { decodeFrame, encodeFrame, type Frame } from "@bb/tunnel-contract";
import { TunnelSession, type TunnelSessionLimits } from "../src/session.js";

class FakeTransport extends EventEmitter {
  readyState = 1;
  readonly bufferedAmount = 0;
  readonly frames: Frame[] = [];
  terminated = false;

  send(data: string | Uint8Array): void {
    if (typeof data !== "string") this.frames.push(decodeFrame(data));
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = 3;
    this.emit("close");
  }

  deliver(frame: Frame): void {
    this.emit("message", Buffer.from(encodeFrame(frame)), true);
  }

  deliverRaw(bytes: Uint8Array): void {
    this.emit("message", Buffer.from(bytes), true);
  }
}

const servers: Server[] = [];
const sessions: TunnelSession[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function startServer(label: string): Promise<{
  url: string;
  hits: string[];
}> {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    request.resume();
    request.on("end", () => response.end(label));
  });
  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
  };
}

function startSession(
  origin: string,
  extra: { limits?: TunnelSessionLimits } = {},
): FakeTransport {
  const transport = new FakeTransport();
  const session = new TunnelSession({
    tunnel: transport,
    log: { warn: () => {} },
    resolveOrigin: () => ({
      kind: "ok",
      resolved: { origin, publicOrigin: "" },
    }),
    terminateOnProtocolError: true,
    ...extra,
  });
  sessions.push(session);
  session.start();
  return transport;
}

function rawOpenHttp(streamId: number, meta: unknown): Uint8Array {
  const payload = new TextEncoder().encode(JSON.stringify(meta));
  const frame = new Uint8Array(5 + payload.length);
  frame[0] = 1;
  new DataView(frame.buffer).setUint32(1, streamId);
  frame.set(payload, 5);
  return frame;
}

describe("TunnelSession with an untrusted peer", () => {
  it("closes only the peer when a frame has the wrong shape", async () => {
    const origin = await startServer("origin");
    const transport = startSession(origin.url);
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    try {
      transport.deliverRaw(
        rawOpenHttp(1, {
          method: "GET",
          path: "/",
          headers: null,
          hasBody: false,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(unhandled).toEqual([]);
    expect(transport.terminated).toBe(true);
    expect(origin.hits).toEqual([]);
  });

  it.each([
    (port: number) => `@127.0.0.1:${port}/escape`,
    (port: number) => `//127.0.0.1:${port}/escape`,
    () => "/\\evil",
    () => "escape",
  ])("refuses a path that would leave the origin (%#)", async (makePath) => {
    const origin = await startServer("origin");
    const other = await startServer("other");
    const transport = startSession(origin.url);
    transport.deliver({
      type: "open-http",
      streamId: 7,
      method: "GET",
      path: makePath(Number(new URL(other.url).port)),
      headers: [],
      hasBody: false,
    });
    await expect
      .poll(() => transport.frames)
      .toContainEqual(
        expect.objectContaining({ type: "close-stream", streamId: 7 }),
      );
    expect(other.hits).toEqual([]);
    expect(origin.hits).toEqual([]);
  });

  it("stops buffering a request body past its limit", async () => {
    const origin = await startServer("origin");
    const transport = startSession(origin.url, {
      limits: {
        maxOpenStreams: 8,
        maxRequestBodyBytes: 1024,
        maxBufferedRequestBytes: 4096,
        maxPendingWsBytes: 1024,
      },
    });
    transport.deliver({
      type: "open-http",
      streamId: 3,
      method: "POST",
      path: "/upload",
      headers: [],
      hasBody: true,
    });
    transport.deliver({
      type: "body-chunk",
      streamId: 3,
      data: new Uint8Array(2048),
    });
    transport.deliver({ type: "body-end", streamId: 3 });
    expect(transport.frames).toContainEqual(
      expect.objectContaining({
        type: "close-stream",
        streamId: 3,
        code: 1009,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(origin.hits).toEqual([]);
  });

  it("counts empty body chunks against the buffered body limit", async () => {
    const origin = await startServer("origin");
    const transport = startSession(origin.url, {
      limits: {
        maxOpenStreams: 8,
        maxRequestBodyBytes: 64 * 1024,
        maxBufferedRequestBytes: 64 * 1024,
        maxPendingWsBytes: 1024,
      },
    });
    transport.deliver({
      type: "open-http",
      streamId: 5,
      method: "POST",
      path: "/upload",
      headers: [],
      hasBody: true,
    });
    for (let index = 0; index < 5_000; index++) {
      transport.deliver({
        type: "body-chunk",
        streamId: 5,
        data: new Uint8Array(0),
      });
    }
    expect(transport.frames).toContainEqual(
      expect.objectContaining({
        type: "close-stream",
        streamId: 5,
        code: 1009,
      }),
    );
  });

  it("refuses streams beyond the open-stream limit", async () => {
    const origin = await startServer("origin");
    const transport = startSession(origin.url, {
      limits: {
        maxOpenStreams: 1,
        maxRequestBodyBytes: 1024,
        maxBufferedRequestBytes: 4096,
        maxPendingWsBytes: 1024,
      },
    });
    for (const streamId of [1, 2]) {
      transport.deliver({
        type: "open-http",
        streamId,
        method: "POST",
        path: "/slow",
        headers: [],
        hasBody: true,
      });
    }
    expect(transport.frames).toContainEqual(
      expect.objectContaining({
        type: "close-stream",
        streamId: 2,
        code: 1013,
      }),
    );
  });
});
