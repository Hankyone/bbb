import { EventEmitter } from "node:events";
import type { PeerConnection } from "node-datachannel";
import { DataChannelTransport } from "./channel.js";
import { MuxClient } from "./mux-client.js";
import {
  DIRECT_LINK_CHANNEL_LABEL,
  DirectLinkUnavailableError,
  closePeerQuietly,
  createPeerConnection,
  gatheredLocalDescription,
  retainDataChannel,
  selectedPath,
} from "./peer.js";
import {
  DIRECT_LINK_OFFERS_PATH,
  DIRECT_LINK_RENEW_INTERVAL_MS,
  directLinkOfferResponseSchema,
  directLinkRenewPath,
  type DirectLinkPath,
} from "./protocol.js";

const OPEN_TIMEOUT_MS = 15_000;
const HEARTBEAT_SILENCE_MS = 50_000;
const LIVENESS_CHECK_MS = 5_000;
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
const UNSUPPORTED_RETRY_MS = 30 * 60_000;
const SIGNAL_TIMEOUT_MS = 15_000;
const STABLE_LINK_MS = 60_000;
const QUICK_RECONNECT_MAX_MS = 1_000;

function jittered(delayMs: number): number {
  return Math.round(delayMs * (0.75 + Math.random() / 2));
}

export interface DirectLinkLogger {
  info?(message: string): void;
  warn(message: string): void;
}

export type DirectLinkClientState =
  | { kind: "stopped" }
  | { kind: "connecting"; since: number }
  | {
      kind: "relay";
      since: number;
      reason: string | null;
      nextAttemptAt: number | null;
    }
  | {
      kind: "direct";
      since: number;
      path: DirectLinkPath | null;
      remoteAddress: string | null;
    };

export interface DirectLinkClientOptions {
  relayUrl: string;
  label: string;
  appOrigin: string | null;
  relayHeaders: () => Promise<Record<string, string>>;
  log: DirectLinkLogger;
  fetch?: typeof fetch;
  createPeer?: (name: string) => PeerConnection | Promise<PeerConnection>;
}

class UnsupportedServerError extends Error {}

export class DirectLinkClient extends EventEmitter {
  private current: DirectLinkClientState = { kind: "stopped" };
  private peer: PeerConnection | null = null;
  private activeMux: MuxClient | null = null;
  private peerId: string | null = null;
  private generation = 0;
  private failures = 0;
  private readonly settleWaiters = new Set<() => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private renewTimer: ReturnType<typeof setInterval> | null = null;
  private livenessTimer: ReturnType<typeof setInterval> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly createPeer: (
    name: string,
  ) => PeerConnection | Promise<PeerConnection>;

  constructor(private readonly options: DirectLinkClientOptions) {
    super();
    this.fetchImpl = options.fetch ?? fetch;
    this.createPeer = options.createPeer ?? createPeerConnection;
  }

  get state(): DirectLinkClientState {
    return this.current;
  }

  get mux(): MuxClient | null {
    return this.current.kind === "direct" ? this.activeMux : null;
  }

  start(): void {
    if (this.current.kind !== "stopped") return;
    void this.connect();
  }

  stop(): void {
    this.generation += 1;
    this.clearTimers();
    this.teardown();
    this.setState({ kind: "stopped" });
  }

  waitForSettled(timeoutMs: number): Promise<void> {
    if (this.current.kind !== "connecting") return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.settleWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.settleWaiters.add(done);
    });
  }

  reconnectNow(): void {
    if (this.current.kind === "stopped" || this.current.kind === "connecting") {
      return;
    }
    if (this.current.kind === "direct" && this.isHealthy()) return;
    this.failures = 0;
    void this.connect();
  }

  private async connect(): Promise<void> {
    const generation = ++this.generation;
    this.clearTimers();
    this.teardown();
    this.setState({ kind: "connecting", since: Date.now() });
    try {
      await this.establish(generation);
    } catch (error) {
      if (generation !== this.generation) return;
      this.teardown();
      const unsupported =
        error instanceof UnsupportedServerError ||
        error instanceof DirectLinkUnavailableError;
      this.scheduleRetry(
        error instanceof Error ? error.message : String(error),
        unsupported,
      );
    }
  }

  private async establish(generation: number): Promise<void> {
    const peer = await this.createPeer(`bb-direct-link-${this.options.label}`);
    if (generation !== this.generation) {
      closePeerQuietly(peer);
      throw new Error("superseded");
    }
    this.peer = peer;
    const channel = retainDataChannel(
      peer.createDataChannel(DIRECT_LINK_CHANNEL_LABEL),
    );
    const offer = await gatheredLocalDescription(peer);
    if (generation !== this.generation) throw new Error("superseded");
    const answer = await this.signal(offer.sdp);
    if (generation !== this.generation) throw new Error("superseded");
    this.peerId = answer.peerId;
    peer.setRemoteDescription(answer.sdp, "answer");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("no direct path found")),
        OPEN_TIMEOUT_MS,
      );
      channel.onOpen(() => {
        clearTimeout(timer);
        resolve();
      });
      peer.onStateChange((state) => {
        if (state === "failed" || state === "closed") {
          clearTimeout(timer);
          reject(new Error(`peer connection ${state}`));
        }
      });
    });
    if (generation !== this.generation) throw new Error("superseded");

    const transport = new DataChannelTransport(channel, () =>
      closePeerQuietly(peer),
    );
    const mux = new MuxClient(transport);
    this.activeMux = mux;
    const openedAt = Date.now();
    mux.on("close", () => {
      if (generation !== this.generation) return;
      this.options.log.warn("direct link dropped; using the relay");
      this.teardown();
      const stable = Date.now() - openedAt >= STABLE_LINK_MS;
      if (stable) this.failures = 0;
      this.scheduleRetry(
        "direct link dropped",
        false,
        stable ? Math.round(Math.random() * QUICK_RECONNECT_MAX_MS) : undefined,
      );
    });
    peer.onStateChange((state) => {
      if (
        generation === this.generation &&
        (state === "disconnected" || state === "failed" || state === "closed")
      ) {
        mux.close();
      }
    });
    const { path, remoteAddress } = selectedPath(peer);
    this.setState({ kind: "direct", since: Date.now(), path, remoteAddress });
    this.options.log.info?.(
      `direct link open over ${path ?? "unknown path"} to ${remoteAddress ?? "unknown address"}`,
    );
    this.renewTimer = setInterval(
      () => void this.renew(generation),
      DIRECT_LINK_RENEW_INTERVAL_MS,
    );
    this.renewTimer.unref?.();
    this.livenessTimer = setInterval(() => {
      if (generation === this.generation && !this.isHealthy()) {
        this.options.log.warn("direct link went quiet; closing it");
        mux.close();
      }
    }, LIVENESS_CHECK_MS);
    this.livenessTimer.unref?.();
  }

  private isHealthy(): boolean {
    const mux = this.activeMux;
    return (
      mux !== null &&
      mux.isOpen &&
      Date.now() - mux.lastReceivedAt < HEARTBEAT_SILENCE_MS
    );
  }

  private async signal(sdp: string) {
    const response = await this.relayFetch(DIRECT_LINK_OFFERS_PATH, {
      sdp,
      label: this.options.label,
      appOrigin: this.options.appOrigin,
    });
    if (
      response.status === 404 ||
      response.status === 403 ||
      response.status === 405 ||
      response.status === 501
    ) {
      throw new UnsupportedServerError(
        `server does not offer direct links (HTTP ${response.status})`,
      );
    }
    if (!response.ok) {
      throw new Error(`direct link offer failed (HTTP ${response.status})`);
    }
    return directLinkOfferResponseSchema.parse(await response.json());
  }

  private async renew(generation: number): Promise<void> {
    const peerId = this.peerId;
    if (peerId === null || generation !== this.generation) return;
    try {
      const response = await this.relayFetch(directLinkRenewPath(peerId), {});
      if (generation !== this.generation) return;
      if (response.status === 404 || response.status === 403) {
        this.options.log.warn("server ended the direct link lease");
        this.activeMux?.close();
      }
    } catch (error) {
      this.options.log.warn(
        `direct link lease renewal failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async relayFetch(path: string, body: unknown): Promise<Response> {
    const headers = await this.options.relayHeaders();
    return this.fetchImpl(new URL(path, this.options.relayUrl), {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SIGNAL_TIMEOUT_MS),
    });
  }

  private scheduleRetry(
    reason: string,
    unsupported: boolean,
    delayOverrideMs?: number,
  ): void {
    const delayMs =
      delayOverrideMs ??
      jittered(
        unsupported
          ? UNSUPPORTED_RETRY_MS
          : RETRY_DELAYS_MS[
              Math.min(this.failures, RETRY_DELAYS_MS.length - 1)
            ]!,
      );
    if (delayOverrideMs === undefined) {
      this.failures += 1;
      this.options.log.warn(
        `direct link unavailable (${reason}); using the relay and retrying in ${Math.round(delayMs / 1000)}s`,
      );
    }
    this.clearTimers();
    const nextAttemptAt = Date.now() + delayMs;
    this.setState({ kind: "relay", since: Date.now(), reason, nextAttemptAt });
    this.retryTimer = setTimeout(() => void this.connect(), delayMs);
    this.retryTimer.unref?.();
  }

  private clearTimers(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    if (this.renewTimer !== null) clearInterval(this.renewTimer);
    if (this.livenessTimer !== null) clearInterval(this.livenessTimer);
    this.retryTimer = null;
    this.renewTimer = null;
    this.livenessTimer = null;
  }

  private teardown(): void {
    const mux = this.activeMux;
    const peer = this.peer;
    this.activeMux = null;
    this.peer = null;
    this.peerId = null;
    mux?.close();
    if (peer !== null) closePeerQuietly(peer);
  }

  private setState(next: DirectLinkClientState): void {
    this.current = next;
    if (next.kind !== "connecting") {
      for (const settle of [...this.settleWaiters]) settle();
    }
    this.emit("change", next);
  }
}
