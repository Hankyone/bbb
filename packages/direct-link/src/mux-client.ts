import { EventEmitter } from "node:events";
import { PassThrough, type Readable } from "node:stream";
import {
  FLOW_CONTROL_ANNOUNCEMENT,
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  MAX_CHUNK_BYTES,
  decodeFrame,
  encodeFrame,
  type Frame,
  type HeaderPair,
} from "@bb/tunnel-contract";
import type { DataChannelTransport } from "./channel.js";

const SEND_BUFFER_HIGH_WATER_BYTES = 1024 * 1024;
const MAX_UNREAD_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_UNSENT_BYTES = 16 * 1024 * 1024;
const SEND_BUFFER_POLL_MS = 10;
const RESPONSE_BUFFER_BYTES = 1024 * 1024;
const READER_PAUSE_BYTES = 2 * 1024 * 1024;

export interface MuxResponse {
  status: number;
  headers: HeaderPair[];
  body: Readable;
}

export interface MuxRequest {
  method: string;
  path: string;
  headers: HeaderPair[];
  body: AsyncIterable<Uint8Array> | null;
  signal?: AbortSignal;
}

interface PendingRequest {
  resolve: (response: MuxResponse) => void;
  reject: (error: Error) => void;
  body: PassThrough | null;
  paused: boolean;
}

export class MuxWebSocket extends EventEmitter {
  open = false;
  closed = false;

  constructor(
    readonly streamId: number,
    private readonly mux: MuxClient,
  ) {
    super();
  }

  send(data: Uint8Array | string, isBinary: boolean): void {
    if (this.closed) return;
    if (this.mux.unsentBytes > MAX_UNSENT_BYTES) {
      this.close(1009, "direct link send buffer full");
      return;
    }
    this.mux.sendFrame({
      type: "ws-data",
      streamId: this.streamId,
      isBinary,
      data: typeof data === "string" ? Buffer.from(data) : data,
    });
  }

  close(code: number, reason: string): void {
    if (this.closed) return;
    this.mux.sendFrame({
      type: "close-stream",
      streamId: this.streamId,
      code,
      reason,
    });
    this.finish(code, reason);
  }

  finish(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.mux.forgetWebSocket(this.streamId);
    this.emit("close", code, reason);
  }
}

export class MuxClient extends EventEmitter {
  private nextStreamId = 1;
  private readonly requests = new Map<number, PendingRequest>();
  private readonly sockets = new Map<number, MuxWebSocket>();
  private closed = false;
  private flowControl = false;
  lastReceivedAt = Date.now();

  constructor(private readonly transport: DataChannelTransport) {
    super();
    transport.on("message", (data: Buffer, isBinary: boolean) =>
      this.onMessage(data, isBinary),
    );
    transport.on("close", () => this.onTransportClose());
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  get unsentBytes(): number {
    return this.transport.bufferedAmount;
  }

  get openStreams(): number {
    return this.requests.size + this.sockets.size;
  }

  close(): void {
    this.transport.terminate();
  }

  request(request: MuxRequest): Promise<MuxResponse> {
    if (this.closed) {
      return Promise.reject(new Error("direct link closed"));
    }
    const streamId = this.allocateStreamId();
    const response = new Promise<MuxResponse>((resolve, reject) => {
      this.requests.set(streamId, {
        resolve,
        reject,
        body: null,
        paused: false,
      });
    });
    this.sendFrame({
      type: "open-http",
      streamId,
      method: request.method,
      path: request.path,
      headers: request.headers,
      hasBody: request.body !== null,
    });
    if (request.body !== null) {
      void this.pumpBody(streamId, request.body);
    }
    request.signal?.addEventListener(
      "abort",
      () => this.abortRequest(streamId, "request aborted"),
      { once: true },
    );
    return response;
  }

  openWebSocket(args: {
    path: string;
    headers: HeaderPair[];
    protocols: string[];
  }): MuxWebSocket {
    const streamId = this.allocateStreamId();
    const socket = new MuxWebSocket(streamId, this);
    if (this.closed) {
      queueMicrotask(() => socket.finish(1011, "direct link closed"));
      return socket;
    }
    this.sockets.set(streamId, socket);
    this.sendFrame({
      type: "open-ws",
      streamId,
      path: args.path,
      headers: args.headers,
      protocols: args.protocols,
    });
    return socket;
  }

  sendFrame(frame: Frame): void {
    if (this.closed) return;
    this.transport.send(encodeFrame(frame));
  }

  forgetWebSocket(streamId: number): void {
    this.sockets.delete(streamId);
  }

  private allocateStreamId(): number {
    const streamId = this.nextStreamId;
    this.nextStreamId = streamId >= 0xffffffff ? 1 : streamId + 1;
    return streamId;
  }

  private async pumpBody(
    streamId: number,
    body: AsyncIterable<Uint8Array>,
  ): Promise<void> {
    try {
      for await (const chunk of body) {
        if (!this.requests.has(streamId)) return;
        for (
          let offset = 0;
          offset < chunk.byteLength;
          offset += MAX_CHUNK_BYTES
        ) {
          this.sendFrame({
            type: "body-chunk",
            streamId,
            data: chunk.subarray(
              offset,
              Math.min(offset + MAX_CHUNK_BYTES, chunk.byteLength),
            ),
          });
          await this.waitForSendBuffer();
        }
      }
      this.sendFrame({ type: "body-end", streamId });
    } catch (error) {
      this.abortRequest(streamId, `request body error: ${String(error)}`);
    }
  }

  private async waitForSendBuffer(): Promise<void> {
    while (
      !this.closed &&
      this.transport.bufferedAmount > SEND_BUFFER_HIGH_WATER_BYTES
    ) {
      await new Promise((resolve) => setTimeout(resolve, SEND_BUFFER_POLL_MS));
    }
  }

  private abortRequest(streamId: number, reason: string): void {
    const pending = this.requests.get(streamId);
    if (pending === undefined) return;
    this.requests.delete(streamId);
    this.sendFrame({ type: "close-stream", streamId, code: 1000, reason });
    const error = new Error(reason);
    if (pending.body === null) pending.reject(error);
    else pending.body.destroy(error);
  }

  private onMessage(data: Buffer, isBinary: boolean): void {
    this.lastReceivedAt = Date.now();
    if (!isBinary) {
      const text = data.toString();
      if (text === HEARTBEAT_REQUEST) {
        this.transport.send(HEARTBEAT_RESPONSE);
      } else if (text === FLOW_CONTROL_ANNOUNCEMENT) {
        this.flowControl = true;
      }
      return;
    }
    let frame: Frame;
    try {
      frame = decodeFrame(data);
    } catch {
      return;
    }
    this.onFrame(frame);
  }

  private onFrame(frame: Frame): void {
    switch (frame.type) {
      case "resp-head": {
        const pending = this.requests.get(frame.streamId);
        if (pending === undefined || pending.body !== null) return;
        pending.body = new PassThrough({
          highWaterMark: RESPONSE_BUFFER_BYTES,
        });
        pending.resolve({
          status: frame.status,
          headers: frame.headers,
          body: pending.body,
        });
        return;
      }
      case "body-chunk": {
        const pending = this.requests.get(frame.streamId);
        if (pending?.body == null) return;
        if (pending.body.writableLength > MAX_UNREAD_RESPONSE_BYTES) {
          this.abortRequest(frame.streamId, "response not being read");
          return;
        }
        const accepted = pending.body.write(Buffer.from(frame.data));
        if (!accepted) this.pauseUnreadResponse(frame.streamId, pending);
        return;
      }
      case "body-end": {
        const pending = this.requests.get(frame.streamId);
        if (pending === undefined) return;
        this.requests.delete(frame.streamId);
        if (pending.body === null) {
          pending.reject(new Error("direct link response ended without head"));
        } else {
          pending.body.end();
        }
        return;
      }
      case "ws-open-ack": {
        const socket = this.sockets.get(frame.streamId);
        if (socket === undefined || socket.open) return;
        socket.open = true;
        socket.emit("open", frame.protocol);
        return;
      }
      case "ws-data": {
        this.sockets
          .get(frame.streamId)
          ?.emit("message", Buffer.from(frame.data), frame.isBinary);
        return;
      }
      case "close-stream": {
        const pending = this.requests.get(frame.streamId);
        if (pending !== undefined) {
          this.requests.delete(frame.streamId);
          const error = new Error(`direct link stream closed: ${frame.reason}`);
          if (pending.body === null) pending.reject(error);
          else pending.body.destroy(error);
          return;
        }
        this.sockets.get(frame.streamId)?.finish(frame.code, frame.reason);
        return;
      }
      case "open-http":
      case "open-ws":
      case "pause-stream":
      case "resume-stream":
        return;
    }
  }

  private pauseUnreadResponse(streamId: number, pending: PendingRequest): void {
    const body = pending.body;
    if (
      !this.flowControl ||
      pending.paused ||
      body === null ||
      body.writableLength < READER_PAUSE_BYTES
    ) {
      return;
    }
    pending.paused = true;
    this.sendFrame({ type: "pause-stream", streamId });
    body.once("drain", () => {
      pending.paused = false;
      if (this.requests.get(streamId) === pending) {
        this.sendFrame({ type: "resume-stream", streamId });
      }
    });
  }

  private onTransportClose(): void {
    if (this.closed) return;
    this.closed = true;
    const error = new Error("direct link closed");
    for (const pending of this.requests.values()) {
      if (pending.body === null) pending.reject(error);
      else pending.body.destroy(error);
    }
    this.requests.clear();
    for (const socket of [...this.sockets.values()]) {
      socket.finish(1001, "direct link closed");
    }
    this.emit("close");
  }
}
