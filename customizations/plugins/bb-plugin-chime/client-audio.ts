import {
  chooseStormNotification,
  isVisibleThread,
  normalizeConfig,
  shouldPlayNotification,
  type ChimeConfig,
  type ChimeNotification,
  type ChimeSignal,
  type QueuedChimeNotification,
  type SoundId,
} from "./domain";
import { StormBuffer } from "./storm-buffer";

const STORM_WINDOW_MS = 1_000;
const LEASE_MS = 2_000;
const LEASE_KEY = "bb-plugin-chime:leader";
const AUDIO_STATUS_KEY = "bb-plugin-chime:audio-status";

interface MissedEvents {
  events: QueuedChimeNotification[];
  config: ChimeConfig;
}

interface Lease {
  owner: string;
  expiresAt: number;
  priority: number;
}

function readLease(): Lease | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(LEASE_KEY) ?? "null") as Partial<Lease> | null;
    return parsed && typeof parsed.owner === "string" && typeof parsed.expiresAt === "number"
      ? { owner: parsed.owner, expiresAt: parsed.expiresAt, priority: typeof parsed.priority === "number" ? parsed.priority : 0 }
      : null;
  } catch {
    return null;
  }
}

export function claimAudioLeadership(clientId: string, now = Date.now(), priority = 0): boolean {
  const lease = readLease();
  if (lease && lease.owner !== clientId && lease.expiresAt > now && lease.priority >= priority) return false;
  localStorage.setItem(LEASE_KEY, JSON.stringify({ owner: clientId, expiresAt: now + LEASE_MS, priority }));
  return readLease()?.owner === clientId;
}

function soundUrl(pluginId: string, soundId: SoundId): string {
  return `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/sound-${soundId}`;
}

export async function playClientSound(pluginId: string, soundId: SoundId, volume: number): Promise<void> {
  const audio = new Audio(soundUrl(pluginId, soundId));
  audio.volume = volume;
  try {
    await audio.play();
    localStorage.setItem(AUDIO_STATUS_KEY, "active");
  } catch (error) {
    localStorage.setItem(AUDIO_STATUS_KEY, "blocked");
    throw error;
  }
}

export function audioActivationStatus(): "active" | "blocked" | "unknown" {
  const status = localStorage.getItem(AUDIO_STATUS_KEY);
  return status === "active" || status === "blocked" ? status : "unknown";
}

export interface AudioClientHost {
  reportVisible(threadId: string): void;
}

export interface AudioClient {
  receive(signal: ChimeSignal): void;
  catchUp(): Promise<void>;
  dispose(): void;
}

export function createAudioClient(pluginId: string, host: AudioClientHost): AudioClient {
  const clientId = crypto.randomUUID();
  const abort = new AbortController();
  const { signal } = abort;
  let latestConfig = normalizeConfig(null);
  let seenThrough = 0;

  const storm = new StormBuffer<ChimeNotification>(
    STORM_WINDOW_MS,
    (notifications) => chooseStormNotification(notifications.filter((notification) =>
      shouldPlayNotification(notification, latestConfig, Date.now(), window.location.pathname),
    )),
    (notification) => {
      if (readLease()?.owner !== clientId) return;
      void playClientSound(
        pluginId,
        latestConfig.eventSounds[notification.kind],
        latestConfig.volume,
      ).catch(() => {});
    },
  );

  const receive = ({ notification, config }: ChimeSignal) => {
    if (signal.aborted) return;
    seenThrough = Math.max(seenThrough, notification.timestamp);
    latestConfig = normalizeConfig(config);
    const visible = document.visibilityState === "visible";
    if (latestConfig.deliveryMode === "server") {
      if (visible && latestConfig.muteVisibleThread && isVisibleThread(notification.threadId, window.location.pathname)) {
        host.reportVisible(notification.threadId);
      }
      return;
    }
    claimAudioLeadership(clientId, Date.now(), visible ? 1 : 0);
    storm.push(notification);
  };

  const catchUp = async () => {
    try {
      const response = await fetch(
        `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/events`,
        { cache: "no-store", signal },
      );
      if (!response.ok) return;
      const { config, events } = await response.json() as MissedEvents;
      const since = seenThrough;
      for (const { notification } of events) {
        if (notification.timestamp > since) receive({ notification, config });
      }
    } catch (error) {
      if (!signal.aborted) console.warn("[plugin:chime] could not collect missed events", error);
    }
  };

  const attemptAudioActivation = () => {
    if (audioActivationStatus() === "active") return;
    const audio = new Audio(soundUrl(pluginId, "soft-rise"));
    audio.volume = 0;
    void audio.play()
      .then(() => localStorage.setItem(AUDIO_STATUS_KEY, "active"))
      .catch(() => localStorage.setItem(AUDIO_STATUS_KEY, "blocked"));
  };
  document.addEventListener("pointerdown", attemptAudioActivation, { once: true, signal });
  document.addEventListener("keydown", attemptAudioActivation, { once: true, signal });

  return {
    receive,
    catchUp,
    dispose() {
      abort.abort();
      storm.dispose();
      const lease = readLease();
      if (lease?.owner === clientId) localStorage.removeItem(LEASE_KEY);
    },
  };
}
