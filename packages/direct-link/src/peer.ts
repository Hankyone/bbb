import type {
  DataChannel,
  DescriptionType,
  PeerConnection,
} from "node-datachannel";
import type { DataChannelLike } from "./channel.js";
import { DIRECT_LINK_ICE_SERVERS, type DirectLinkPath } from "./protocol.js";

type NodeDataChannel = (typeof import("node-datachannel"))["default"];

const GATHER_TIMEOUT_MS = 4_000;
const MAX_MESSAGE_BYTES = 256 * 1024;

export const DIRECT_LINK_CHANNEL_LABEL = "bb-direct-link";

let loadedRuntime: NodeDataChannel | null = null;
let runtimeLoad: Promise<NodeDataChannel> | null = null;
const retainedChannels = new Set<DataChannel>();

export interface RetainedDataChannel extends DataChannelLike {
  onOpen(cb: () => void): void;
}

export class DirectLinkUnavailableError extends Error {}

export function loadDirectLinkRuntime(): Promise<NodeDataChannel> {
  runtimeLoad ??= import("node-datachannel").then(
    (module) => {
      loadedRuntime = module.default;
      return module.default;
    },
    (error: unknown) => {
      throw new DirectLinkUnavailableError(
        `direct link: the WebRTC runtime could not load (${error instanceof Error ? error.message : String(error)})`,
      );
    },
  );
  return runtimeLoad;
}

export async function createPeerConnection(
  name: string,
  options: { mtu?: number } = {},
): Promise<PeerConnection> {
  const runtime = await loadDirectLinkRuntime();
  return new runtime.PeerConnection(name, {
    iceServers: DIRECT_LINK_ICE_SERVERS,
    maxMessageSize: MAX_MESSAGE_BYTES,
    ...options,
  });
}

export function gatheredLocalDescription(
  peer: PeerConnection,
  timeoutMs: number = GATHER_TIMEOUT_MS,
): Promise<{ sdp: string; type: DescriptionType }> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      const description = peer.localDescription();
      if (description === null) {
        reject(new Error("direct link: no local description was produced"));
        return;
      }
      resolve(description);
    };
    const timer = setTimeout(finish, timeoutMs);
    peer.onGatheringStateChange((state) => {
      if (state === "complete") finish();
    });
    if (peer.gatheringState() === "complete") finish();
  });
}

export function selectedPath(peer: PeerConnection): {
  path: DirectLinkPath | null;
  remoteAddress: string | null;
} {
  try {
    const pair = peer.getSelectedCandidatePair();
    if (pair === null) return { path: null, remoteAddress: null };
    return {
      path:
        pair.local.type === "host" && pair.remote.type === "host"
          ? "local-network"
          : "internet",
      remoteAddress: pair.remote.address,
    };
  } catch {
    return { path: null, remoteAddress: null };
  }
}

export function closePeerQuietly(peer: PeerConnection): void {
  try {
    peer.close();
  } catch {}
}

export function retainDataChannel(channel: DataChannel): RetainedDataChannel {
  retainedChannels.add(channel);
  let closedListener = () => {};
  channel.onClosed(() => {
    closedListener();
    setImmediate(() => retainedChannels.delete(channel));
  });
  return {
    sendMessageBinary: (buffer) => channel.sendMessageBinary(buffer),
    bufferedAmount: () => channel.bufferedAmount(),
    maxMessageSize: () => channel.maxMessageSize(),
    isOpen: () => channel.isOpen(),
    close: () => channel.close(),
    onOpen: (cb) => channel.onOpen(cb),
    onMessage: (cb) => channel.onMessage(cb),
    onError: (cb) => channel.onError(cb),
    onClosed: (cb) => {
      closedListener = cb;
    },
  };
}

export function shutdownDirectLinkRuntime(): void {
  const runtime = loadedRuntime;
  loadedRuntime = null;
  runtime?.cleanup();
  retainedChannels.clear();
}
