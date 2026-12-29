export const PROTOCOL_VERSION = 1;

export const TUNNEL_PROTOCOL_QUERY_PARAM = "v";

export const HEARTBEAT_REQUEST = "bbt:hb";
export const HEARTBEAT_RESPONSE = "bbt:hb-ack";
export const FLOW_CONTROL_ANNOUNCEMENT = "bbt:flow-control";
export const TUNNEL_REPLACED_CLOSE_REASON =
  "replaced by a new tunnel connection";

export const MAX_CHUNK_BYTES = 1024 * 1024;

const FRAME_TYPE = {
  openHttp: 1,
  bodyChunk: 2,
  bodyEnd: 3,
  respHead: 4,
  openWs: 5,
  wsOpenAck: 6,
  wsData: 7,
  closeStream: 8,
  pauseStream: 9,
  resumeStream: 10,
} as const;

export type HeaderPair = [name: string, value: string];

export interface OpenHttpFrame {
  type: "open-http";
  streamId: number;
  method: string;
  path: string;
  headers: HeaderPair[];
  hasBody: boolean;
  target?: string;
}

interface BodyChunkFrame {
  type: "body-chunk";
  streamId: number;
  data: Uint8Array;
}

interface BodyEndFrame {
  type: "body-end";
  streamId: number;
}

interface RespHeadFrame {
  type: "resp-head";
  streamId: number;
  status: number;
  headers: HeaderPair[];
}

export interface OpenWsFrame {
  type: "open-ws";
  streamId: number;
  path: string;
  headers: HeaderPair[];
  protocols: string[];
  target?: string;
}

interface WsOpenAckFrame {
  type: "ws-open-ack";
  streamId: number;
  protocol: string | null;
}

interface WsDataFrame {
  type: "ws-data";
  streamId: number;
  isBinary: boolean;
  data: Uint8Array;
}

interface CloseStreamFrame {
  type: "close-stream";
  streamId: number;
  code: number;
  reason: string;
}

interface PauseStreamFrame {
  type: "pause-stream";
  streamId: number;
}

interface ResumeStreamFrame {
  type: "resume-stream";
  streamId: number;
}

export type Frame =
  | OpenHttpFrame
  | BodyChunkFrame
  | BodyEndFrame
  | RespHeadFrame
  | OpenWsFrame
  | WsOpenAckFrame
  | WsDataFrame
  | CloseStreamFrame
  | PauseStreamFrame
  | ResumeStreamFrame;

const FRAME_TYPE_NAMES = new Map<number, Frame["type"]>([
  [FRAME_TYPE.openHttp, "open-http"],
  [FRAME_TYPE.bodyChunk, "body-chunk"],
  [FRAME_TYPE.bodyEnd, "body-end"],
  [FRAME_TYPE.respHead, "resp-head"],
  [FRAME_TYPE.openWs, "open-ws"],
  [FRAME_TYPE.wsOpenAck, "ws-open-ack"],
  [FRAME_TYPE.wsData, "ws-data"],
  [FRAME_TYPE.closeStream, "close-stream"],
  [FRAME_TYPE.pauseStream, "pause-stream"],
  [FRAME_TYPE.resumeStream, "resume-stream"],
]);

const FRAME_HEADER_BYTES = 5;

function frameBytes(message: ArrayBuffer | Uint8Array): Uint8Array {
  const buf = message instanceof Uint8Array ? message : new Uint8Array(message);
  if (buf.length < FRAME_HEADER_BYTES) {
    throw new Error(`tunnel-contract: frame too short (${buf.length} bytes)`);
  }
  return buf;
}

export function peekFrame(message: ArrayBuffer | Uint8Array): {
  type: Frame["type"];
  streamId: number;
} {
  const buf = frameBytes(message);
  const type = FRAME_TYPE_NAMES.get(buf[0]);
  if (type === undefined) {
    throw new Error(`tunnel-contract: unknown frame type ${buf[0]}`);
  }
  return {
    type,
    streamId: new DataView(buf.buffer, buf.byteOffset).getUint32(1),
  };
}

export function setFrameStreamId(
  message: ArrayBuffer | Uint8Array,
  streamId: number,
): Uint8Array {
  if (!Number.isInteger(streamId) || streamId < 0 || streamId > 0xffffffff) {
    throw new Error(`tunnel-contract: stream id out of range: ${streamId}`);
  }
  const buf = frameBytes(message);
  new DataView(buf.buffer, buf.byteOffset).setUint32(1, streamId);
  return buf;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function withHeader(
  type: number,
  streamId: number,
  payload: Uint8Array,
): Uint8Array {
  if (!Number.isInteger(streamId) || streamId < 0 || streamId > 0xffffffff) {
    throw new Error(`tunnel-contract: stream id out of range: ${streamId}`);
  }
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, streamId);
  out.set(payload, 5);
  return out;
}

function jsonPayload(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

export function encodeFrame(frame: Frame): Uint8Array {
  switch (frame.type) {
    case "open-http":
      return withHeader(
        FRAME_TYPE.openHttp,
        frame.streamId,
        jsonPayload({
          method: frame.method,
          path: frame.path,
          headers: frame.headers,
          hasBody: frame.hasBody,
          ...(frame.target !== undefined ? { target: frame.target } : {}),
        }),
      );
    case "body-chunk": {
      if (frame.data.length > MAX_CHUNK_BYTES) {
        throw new Error(
          `tunnel-contract: body chunk of ${frame.data.length} bytes exceeds MAX_CHUNK_BYTES`,
        );
      }
      return withHeader(FRAME_TYPE.bodyChunk, frame.streamId, frame.data);
    }
    case "body-end":
      return withHeader(FRAME_TYPE.bodyEnd, frame.streamId, new Uint8Array(0));
    case "resp-head":
      return withHeader(
        FRAME_TYPE.respHead,
        frame.streamId,
        jsonPayload({ status: frame.status, headers: frame.headers }),
      );
    case "open-ws":
      return withHeader(
        FRAME_TYPE.openWs,
        frame.streamId,
        jsonPayload({
          path: frame.path,
          headers: frame.headers,
          protocols: frame.protocols,
          ...(frame.target !== undefined ? { target: frame.target } : {}),
        }),
      );
    case "ws-open-ack":
      return withHeader(
        FRAME_TYPE.wsOpenAck,
        frame.streamId,
        jsonPayload({ protocol: frame.protocol }),
      );
    case "ws-data": {
      const payload = new Uint8Array(1 + frame.data.length);
      payload[0] = frame.isBinary ? 1 : 0;
      payload.set(frame.data, 1);
      return withHeader(FRAME_TYPE.wsData, frame.streamId, payload);
    }
    case "close-stream":
      return withHeader(
        FRAME_TYPE.closeStream,
        frame.streamId,
        jsonPayload({ code: frame.code, reason: frame.reason }),
      );
    case "pause-stream":
      return withHeader(
        FRAME_TYPE.pauseStream,
        frame.streamId,
        new Uint8Array(0),
      );
    case "resume-stream":
      return withHeader(
        FRAME_TYPE.resumeStream,
        frame.streamId,
        new Uint8Array(0),
      );
  }
}

const MAX_HEADER_PAIRS = 512;
const MAX_TEXT_FIELD_CHARS = 64 * 1024;
const MAX_PROTOCOLS = 64;

function parseJsonObject(
  payload: Uint8Array,
  what: string,
): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(payload));
  } catch {
    throw new Error(`tunnel-contract: malformed ${what} frame payload`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`tunnel-contract: malformed ${what} frame payload`);
  }
  return value as Record<string, unknown>;
}

function invalid(what: string, field: string): Error {
  return new Error(`tunnel-contract: invalid ${field} in ${what} frame`);
}

function readText(
  meta: Record<string, unknown>,
  field: string,
  what: string,
): string {
  const value = meta[field];
  if (typeof value !== "string" || value.length > MAX_TEXT_FIELD_CHARS) {
    throw invalid(what, field);
  }
  return value;
}

function readOptionalText(
  meta: Record<string, unknown>,
  field: string,
  what: string,
): string | undefined {
  return meta[field] === undefined ? undefined : readText(meta, field, what);
}

function readInteger(
  meta: Record<string, unknown>,
  field: string,
  what: string,
  min: number,
  max: number,
): number {
  const value = meta[field];
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw invalid(what, field);
  }
  return value;
}

function readHeaders(
  meta: Record<string, unknown>,
  what: string,
): HeaderPair[] {
  const value = meta.headers;
  if (!Array.isArray(value) || value.length > MAX_HEADER_PAIRS) {
    throw invalid(what, "headers");
  }
  return value.map((pair) => {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== "string" ||
      typeof pair[1] !== "string" ||
      pair[0].length > MAX_TEXT_FIELD_CHARS ||
      pair[1].length > MAX_TEXT_FIELD_CHARS
    ) {
      throw invalid(what, "headers");
    }
    return [pair[0], pair[1]];
  });
}

function readProtocols(meta: Record<string, unknown>, what: string): string[] {
  const value = meta.protocols;
  if (
    !Array.isArray(value) ||
    value.length > MAX_PROTOCOLS ||
    !value.every(
      (protocol) =>
        typeof protocol === "string" && protocol.length <= MAX_TEXT_FIELD_CHARS,
    )
  ) {
    throw invalid(what, "protocols");
  }
  return value as string[];
}

function withTarget(
  target: string | undefined,
): { target: string } | Record<string, never> {
  return target === undefined ? {} : { target };
}

export function decodeFrame(message: ArrayBuffer | Uint8Array): Frame {
  const buf = message instanceof Uint8Array ? message : new Uint8Array(message);
  if (buf.length < 5) {
    throw new Error(`tunnel-contract: frame too short (${buf.length} bytes)`);
  }
  const type = buf[0];
  const streamId = new DataView(buf.buffer, buf.byteOffset).getUint32(1);
  const payload = buf.subarray(5);
  switch (type) {
    case FRAME_TYPE.openHttp: {
      const meta = parseJsonObject(payload, "open-http");
      if (typeof meta.hasBody !== "boolean") {
        throw invalid("open-http", "hasBody");
      }
      return {
        type: "open-http",
        streamId,
        method: readText(meta, "method", "open-http"),
        path: readText(meta, "path", "open-http"),
        headers: readHeaders(meta, "open-http"),
        hasBody: meta.hasBody,
        ...withTarget(readOptionalText(meta, "target", "open-http")),
      };
    }
    case FRAME_TYPE.bodyChunk:
      return { type: "body-chunk", streamId, data: payload };
    case FRAME_TYPE.bodyEnd:
      return { type: "body-end", streamId };
    case FRAME_TYPE.respHead: {
      const meta = parseJsonObject(payload, "resp-head");
      return {
        type: "resp-head",
        streamId,
        status: readInteger(meta, "status", "resp-head", 100, 599),
        headers: readHeaders(meta, "resp-head"),
      };
    }
    case FRAME_TYPE.openWs: {
      const meta = parseJsonObject(payload, "open-ws");
      return {
        type: "open-ws",
        streamId,
        path: readText(meta, "path", "open-ws"),
        headers: readHeaders(meta, "open-ws"),
        protocols: readProtocols(meta, "open-ws"),
        ...withTarget(readOptionalText(meta, "target", "open-ws")),
      };
    }
    case FRAME_TYPE.wsOpenAck: {
      const meta = parseJsonObject(payload, "ws-open-ack");
      const protocol = meta.protocol;
      if (protocol !== null && typeof protocol !== "string") {
        throw invalid("ws-open-ack", "protocol");
      }
      return { type: "ws-open-ack", streamId, protocol };
    }
    case FRAME_TYPE.wsData: {
      if (payload.length < 1) {
        throw new Error("tunnel-contract: ws-data frame missing binary flag");
      }
      return {
        type: "ws-data",
        streamId,
        isBinary: payload[0] === 1,
        data: payload.subarray(1),
      };
    }
    case FRAME_TYPE.closeStream: {
      const meta = parseJsonObject(payload, "close-stream");
      return {
        type: "close-stream",
        streamId,
        code: readInteger(meta, "code", "close-stream", 0, 65535),
        reason: readText(meta, "reason", "close-stream"),
      };
    }
    case FRAME_TYPE.pauseStream:
      return { type: "pause-stream", streamId };
    case FRAME_TYPE.resumeStream:
      return { type: "resume-stream", streamId };
    default:
      throw new Error(`tunnel-contract: unknown frame type ${type}`);
  }
}

export function isOriginFormPath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    return false;
  }
  try {
    return new URL(path, "http://bb.invalid").origin === "http://bb.invalid";
  } catch {
    return false;
  }
}

export function* chunkBody(
  streamId: number,
  data: Uint8Array,
): Generator<BodyChunkFrame> {
  for (let offset = 0; offset < data.length; offset += MAX_CHUNK_BYTES) {
    yield {
      type: "body-chunk",
      streamId,
      data: data.subarray(
        offset,
        Math.min(offset + MAX_CHUNK_BYTES, data.length),
      ),
    };
  }
}
