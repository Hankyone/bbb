import { randomBytes } from "node:crypto";
import type { PeerConnection } from "node-datachannel";
import {
  TunnelSession,
  type TunnelClientLogger,
  type TunnelSessionLimits,
} from "@bb/tunnel-client";
import {
  FLOW_CONTROL_ANNOUNCEMENT,
  type HeaderPair,
} from "@bb/tunnel-contract";
import { DataChannelTransport } from "./channel.js";
import {
  offerMayBeFromHomeNetwork,
  sharesPublicAddress,
} from "./home-network.js";
import {
  closePeerQuietly,
  createPeerConnection,
  gatheredLocalDescription,
  retainDataChannel,
  selectedPath,
} from "./peer.js";
import { directLinkRequestAllowed } from "./policy.js";
import {
  DIRECT_LINK_LEASE_MS,
  type DirectLinkOfferResponse,
  type DirectLinkPath,
  type DirectLinkPeerSummary,
} from "./protocol.js";

const HOME_NETWORK_MTU = 750;
const OPEN_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_PEERS = 32;
const MAX_PEERS_PER_DEVICE = 4;
const MAX_INBOUND_MESSAGE_BYTES = 16 * 1024 * 1024;
const PEER_SESSION_LIMITS: TunnelSessionLimits = {
  maxOpenStreams: 256,
  maxRequestBodyBytes: 128 * 1024 * 1024,
  maxBufferedRequestBytes: 128 * 1024 * 1024,
  maxPendingWsBytes: 4 * 1024 * 1024,
};
const SEND_BUFFER_HIGH_WATER_BYTES = 256 * 1024;
const GATE_HEADER_PREFIX = "x-bb-gate-";
const STRIPPED_PEER_HEADERS = new Set(["cookie", "x-bb-connect-machine"]);

export const DIRECT_LINK_INGRESS_HEADER = "x-bb-gate-direct-link";

export interface DirectLinkPeerAuth {
  kind: "session" | "machine";
  machineId: string | null;
}

export class DirectLinkCapacityError extends Error {}

interface PeerRecord {
  peerId: string;
  label: string;
  auth: DirectLinkPeerAuth;
  appOrigin: string | null;
  peer: PeerConnection;
  transport: DataChannelTransport | null;
  session: TunnelSession | null;
  createdAt: number;
  openedAt: number | null;
  leaseExpiresAt: number;
  path: DirectLinkPath | null;
  remoteAddress: string | null;
  openTimer: ReturnType<typeof setTimeout> | null;
  leaseTimer: ReturnType<typeof setTimeout>;
}

export interface DirectLinkTunnelMarker {
  header: string;
  value: string;
}

export interface DirectLinkServerOptions {
  getLoopbackBaseUrl: () => string;
  tunnelMarker: DirectLinkTunnelMarker;
  log: TunnelClientLogger;
  leaseMs?: number;
  maxPeers?: number;
  createPeer?: CreatePeer;
}

type CreatePeer = (
  name: string,
  options: { mtu?: number },
) => PeerConnection | Promise<PeerConnection>;

export type DirectLinkRenewResult = "renewed" | "unknown" | "forbidden";

export function directLinkRequestHeaders(
  headers: HeaderPair[],
  auth: DirectLinkPeerAuth,
  tunnelMarker: DirectLinkTunnelMarker,
): HeaderPair[] {
  const markerHeader = tunnelMarker.header.toLowerCase();
  const forwarded = headers.filter(([name]) => {
    const lower = name.toLowerCase();
    return (
      !lower.startsWith(GATE_HEADER_PREFIX) &&
      !STRIPPED_PEER_HEADERS.has(lower) &&
      lower !== markerHeader
    );
  });
  forwarded.push([tunnelMarker.header, tunnelMarker.value]);
  forwarded.push(["x-bb-gate-auth", auth.kind]);
  forwarded.push([DIRECT_LINK_INGRESS_HEADER, "1"]);
  if (auth.machineId !== null) {
    forwarded.push(["x-bb-gate-machine-id", auth.machineId]);
  }
  return forwarded;
}

function identityKey(auth: DirectLinkPeerAuth): string {
  return `${auth.kind}:${auth.machineId ?? ""}`;
}

function deviceKey(auth: DirectLinkPeerAuth, label: string): string {
  return `${identityKey(auth)}:${label}`;
}

function sameAuth(a: DirectLinkPeerAuth, b: DirectLinkPeerAuth): boolean {
  return identityKey(a) === identityKey(b);
}

export class DirectLinkServer {
  private readonly peers = new Map<string, PeerRecord>();
  private readonly pending = new Map<string, number>();
  private pendingTotal = 0;
  private readonly leaseMs: number;
  private readonly maxPeers: number;
  private readonly createPeer: CreatePeer;

  constructor(private readonly options: DirectLinkServerOptions) {
    this.leaseMs = options.leaseMs ?? DIRECT_LINK_LEASE_MS;
    this.maxPeers = options.maxPeers ?? DEFAULT_MAX_PEERS;
    this.createPeer = options.createPeer ?? createPeerConnection;
  }

  async accept(args: {
    sdp: string;
    label: string;
    appOrigin: string | null;
    auth: DirectLinkPeerAuth;
  }): Promise<DirectLinkOfferResponse> {
    const key = deviceKey(args.auth, args.label);
    this.reserve(key);
    try {
      if (offerMayBeFromHomeNetwork(args.sdp)) {
        const response = await this.answer(args, { mtu: HOME_NETWORK_MTU });
        if (sharesPublicAddress(args.sdp, response.sdp)) return response;
        this.close(response.peerId, "client is on another network");
      }
      return await this.answer(args, {});
    } finally {
      this.release(key);
    }
  }

  renew(peerId: string, auth: DirectLinkPeerAuth): DirectLinkRenewResult {
    const record = this.peers.get(peerId);
    if (record === undefined) return "unknown";
    if (!sameAuth(record.auth, auth)) return "forbidden";
    clearTimeout(record.leaseTimer);
    record.leaseExpiresAt = Date.now() + this.leaseMs;
    record.leaseTimer = setTimeout(
      () => this.close(peerId, "direct link lease expired"),
      this.leaseMs,
    );
    record.leaseTimer.unref?.();
    return "renewed";
  }

  list(): DirectLinkPeerSummary[] {
    const now = Date.now();
    return [...this.peers.values()].map((record) => {
      const snapshot = record.session?.snapshot(now);
      return {
        peerId: record.peerId,
        label: record.label,
        auth: record.auth.kind,
        machineId: record.auth.machineId,
        state: record.openedAt === null ? "connecting" : "open",
        path: record.path,
        remoteAddress: record.remoteAddress,
        createdAt: record.createdAt,
        openedAt: record.openedAt,
        leaseExpiresAt: record.leaseExpiresAt,
        bytesReceived: record.transport?.bytesReceived ?? 0,
        bytesSent: record.transport?.bytesSent ?? 0,
        openHttpStreams: snapshot?.openHttpStreams ?? 0,
        openWsStreams: snapshot?.openWsStreams ?? 0,
      };
    });
  }

  close(peerId: string, reason: string): void {
    const record = this.peers.get(peerId);
    if (record === undefined) return;
    this.peers.delete(peerId);
    if (record.openTimer !== null) clearTimeout(record.openTimer);
    clearTimeout(record.leaseTimer);
    record.session?.dispose();
    closePeerQuietly(record.peer);
    if (record.openedAt !== null) {
      this.options.log.info?.(
        `direct link closed: ${record.label} (${reason})`,
      );
    }
  }

  stop(): void {
    for (const peerId of [...this.peers.keys()]) {
      this.close(peerId, "server stopping");
    }
  }

  private reserve(key: string): void {
    const ownPeers = [...this.peers.values()]
      .filter((record) => deviceKey(record.auth, record.label) === key)
      .sort((a, b) => a.createdAt - b.createdAt);
    const ownPending = this.pending.get(key) ?? 0;
    if (ownPending >= MAX_PEERS_PER_DEVICE) {
      throw new DirectLinkCapacityError(
        "too many direct links are being set up for this device",
      );
    }
    const evictions = ownPeers.slice(
      0,
      Math.max(0, ownPeers.length + ownPending + 1 - MAX_PEERS_PER_DEVICE),
    );
    if (
      this.peers.size - evictions.length + this.pendingTotal >=
      this.maxPeers
    ) {
      throw new DirectLinkCapacityError(
        "this server has too many direct links",
      );
    }
    for (const record of evictions) {
      this.close(record.peerId, "replaced by a newer direct link");
    }
    this.pending.set(key, ownPending + 1);
    this.pendingTotal += 1;
  }

  private release(key: string): void {
    const remaining = (this.pending.get(key) ?? 1) - 1;
    if (remaining > 0) this.pending.set(key, remaining);
    else this.pending.delete(key);
    this.pendingTotal -= 1;
  }

  private async answer(
    args: {
      sdp: string;
      label: string;
      appOrigin: string | null;
      auth: DirectLinkPeerAuth;
    },
    peerOptions: { mtu?: number },
  ): Promise<DirectLinkOfferResponse> {
    const peerId = `dl_${randomBytes(12).toString("base64url")}`;
    const peer = await this.createPeer(peerId, peerOptions);
    const now = Date.now();
    const record: PeerRecord = {
      peerId,
      label: args.label,
      auth: args.auth,
      appOrigin: args.appOrigin,
      peer,
      transport: null,
      session: null,
      createdAt: now,
      openedAt: null,
      leaseExpiresAt: now + this.leaseMs,
      path: null,
      remoteAddress: null,
      openTimer: setTimeout(
        () => this.close(peerId, "direct link did not open in time"),
        OPEN_TIMEOUT_MS,
      ),
      leaseTimer: setTimeout(
        () => this.close(peerId, "direct link lease expired"),
        this.leaseMs,
      ),
    };
    record.openTimer?.unref?.();
    record.leaseTimer.unref?.();
    this.peers.set(peerId, record);

    peer.onStateChange((state) => {
      if (state === "failed" || state === "closed") {
        this.close(peerId, `peer connection ${state}`);
      }
    });
    peer.onDataChannel((nativeChannel) => {
      const channel = retainDataChannel(nativeChannel);
      if (record.transport !== null || !this.peers.has(peerId)) {
        channel.close();
        return;
      }
      const transport = new DataChannelTransport(
        channel,
        () => this.close(peerId, "direct link terminated"),
        MAX_INBOUND_MESSAGE_BYTES,
      );
      record.transport = transport;
      const session = new TunnelSession({
        tunnel: transport,
        log: this.options.log,
        resolveOrigin: (target) =>
          target === undefined
            ? {
                kind: "ok",
                resolved: {
                  origin: this.options.getLoopbackBaseUrl(),
                  publicOrigin: record.appOrigin ?? "",
                },
              }
            : { kind: "unregistered" },
        rewriteRequestHeaders: (headers) =>
          directLinkRequestHeaders(
            headers,
            record.auth,
            this.options.tunnelMarker,
          ),
        authorizeRequest: (request) =>
          directLinkRequestAllowed(record.auth.kind, request),
        limits: PEER_SESSION_LIMITS,
        sendBufferHighWaterBytes: SEND_BUFFER_HIGH_WATER_BYTES,
        terminateOnProtocolError: true,
      });
      record.session = session;
      session.start();
      transport.on("close", () => this.close(peerId, "direct link closed"));
      const opened = () => {
        if (record.openTimer !== null) clearTimeout(record.openTimer);
        record.openTimer = null;
        record.openedAt = Date.now();
        Object.assign(record, selectedPath(peer));
        transport.send(FLOW_CONTROL_ANNOUNCEMENT);
        this.options.log.info?.(
          `direct link opened: ${record.label} (${record.auth.kind}) over ${record.path ?? "unknown path"} from ${record.remoteAddress ?? "unknown address"}`,
        );
      };
      if (channel.isOpen()) opened();
      else channel.onOpen(opened);
    });

    try {
      peer.setRemoteDescription(args.sdp, "offer");
      const answer = await gatheredLocalDescription(peer);
      return { peerId, sdp: answer.sdp, leaseMs: this.leaseMs };
    } catch (error) {
      this.close(peerId, "offer rejected");
      throw error;
    }
  }
}
