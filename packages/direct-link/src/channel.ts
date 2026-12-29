import { EventEmitter } from "node:events";
import type { TunnelTransport } from "@bb/tunnel-client";

const BINARY_FLAG = 1;
const FINAL_FLAG = 2;
const MAX_FRAGMENT_BYTES = 64 * 1024;
const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const FRAGMENT_OVERHEAD_BYTES = 64;
const OPEN = 1;
const CLOSED = 3;

export interface DataChannelLike {
  sendMessageBinary(buffer: Buffer | Uint8Array): boolean;
  bufferedAmount(): number;
  maxMessageSize(): number;
  isOpen(): boolean;
  close(): void;
  onMessage(cb: (msg: string | Buffer | ArrayBuffer) => void): void;
  onClosed(cb: () => void): void;
  onError(cb: (err: string) => void): void;
}

export function fragmentMessage(
  data: Uint8Array,
  isBinary: boolean,
  maxFragmentBytes: number,
): Buffer[] {
  const payloadBytes = Math.max(1, maxFragmentBytes - 1);
  const fragments: Buffer[] = [];
  let offset = 0;
  do {
    const end = Math.min(offset + payloadBytes, data.byteLength);
    const fragment = Buffer.allocUnsafe(1 + end - offset);
    fragment[0] =
      (isBinary ? BINARY_FLAG : 0) | (end === data.byteLength ? FINAL_FLAG : 0);
    fragment.set(data.subarray(offset, end), 1);
    fragments.push(fragment);
    offset = end;
  } while (offset < data.byteLength);
  return fragments;
}

export class FragmentAssembler {
  private parts: Buffer[] = [];
  private bytes = 0;

  constructor(
    private readonly maxMessageBytes: number = DEFAULT_MAX_MESSAGE_BYTES,
  ) {}

  push(fragment: Buffer): { data: Buffer; isBinary: boolean } | null {
    if (fragment.byteLength < 1) {
      throw new Error("direct link: empty fragment");
    }
    this.bytes += fragment.byteLength + FRAGMENT_OVERHEAD_BYTES;
    if (this.bytes > this.maxMessageBytes) {
      throw new Error("direct link: message too large");
    }
    const flags = fragment[0]!;
    this.parts.push(fragment.subarray(1));
    if ((flags & FINAL_FLAG) === 0) return null;
    const data =
      this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts);
    this.parts = [];
    this.bytes = 0;
    return { data, isBinary: (flags & BINARY_FLAG) !== 0 };
  }
}

export class DataChannelTransport
  extends EventEmitter
  implements TunnelTransport
{
  private closed = false;
  private readonly assembler: FragmentAssembler;
  private readonly maxFragmentBytes: number;
  bytesReceived = 0;
  bytesSent = 0;

  constructor(
    private readonly channel: DataChannelLike,
    private readonly onTerminate: () => void = () => channel.close(),
    maxMessageBytes: number = DEFAULT_MAX_MESSAGE_BYTES,
  ) {
    super();
    this.assembler = new FragmentAssembler(maxMessageBytes);
    this.maxFragmentBytes = Math.min(
      channel.maxMessageSize() || MAX_FRAGMENT_BYTES,
      MAX_FRAGMENT_BYTES,
    );
    channel.onMessage((message) => this.onChannelMessage(message));
    channel.onClosed(() => this.markClosed());
    channel.onError(() => this.terminate());
  }

  get readyState(): number {
    return this.closed ? CLOSED : OPEN;
  }

  get bufferedAmount(): number {
    if (this.closed) return 0;
    try {
      return this.channel.bufferedAmount();
    } catch {
      return 0;
    }
  }

  send(data: string | Uint8Array): void {
    if (this.closed) return;
    const isBinary = typeof data !== "string";
    const bytes = isBinary ? data : Buffer.from(data);
    try {
      for (const fragment of fragmentMessage(
        bytes,
        isBinary,
        this.maxFragmentBytes,
      )) {
        this.channel.sendMessageBinary(fragment);
      }
      this.bytesSent += bytes.byteLength;
    } catch {
      this.terminate();
    }
  }

  terminate(): void {
    if (this.closed) return;
    try {
      this.onTerminate();
    } finally {
      this.markClosed();
    }
  }

  private onChannelMessage(message: string | Buffer | ArrayBuffer): void {
    if (typeof message === "string") return;
    const fragment = Buffer.isBuffer(message)
      ? message
      : Buffer.from(message as ArrayBuffer);
    let assembled: { data: Buffer; isBinary: boolean } | null;
    try {
      assembled = this.assembler.push(fragment);
    } catch {
      this.terminate();
      return;
    }
    if (assembled === null) return;
    this.bytesReceived += assembled.data.byteLength;
    this.emit("message", assembled.data, assembled.isBinary);
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }
}
