// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimAudioLeadership, createAudioClient, type AudioClient } from "./client-audio";
import { DEFAULT_CONFIG, type ChimeConfig, type ChimeSignal } from "./domain";

describe("audio client leadership", () => {
  beforeEach(() => localStorage.clear());

  it("allows one leader per origin until its lease expires", () => {
    expect(claimAudioLeadership("client-a", 1_000)).toBe(true);
    expect(claimAudioLeadership("client-b", 1_500)).toBe(false);
    expect(claimAudioLeadership("client-b", 3_001)).toBe(true);
  });

  it("lets the current leader renew its lease", () => {
    expect(claimAudioLeadership("client-a", 1_000)).toBe(true);
    expect(claimAudioLeadership("client-a", 2_500)).toBe(true);
    expect(claimAudioLeadership("client-b", 3_000)).toBe(false);
  });

  it("lets a visible client preempt a hidden leader", () => {
    expect(claimAudioLeadership("hidden-client", 1_000, 0)).toBe(true);
    expect(claimAudioLeadership("visible-client", 1_100, 1)).toBe(true);
    expect(claimAudioLeadership("hidden-client", 1_200, 0)).toBe(false);
  });
});

describe("audio client", () => {
  const played: string[] = [];
  const reported: string[] = [];
  const clients: AudioClient[] = [];
  let missed: ChimeSignal["notification"][] = [];
  const fetchEvents = vi.fn(async () =>
    Response.json({ config: DEFAULT_CONFIG, events: missed.map((notification) => ({ notification })) }));

  const open = () => {
    const client = createAudioClient("chime", { reportVisible: (threadId) => reported.push(threadId) });
    clients.push(client);
    return client;
  };
  const signal = (threadId: string, config: Partial<ChimeConfig> = {}): ChimeSignal => ({
    notification: { kind: "completed", threadId, projectId: "p1", timestamp: Date.now() },
    config: { ...DEFAULT_CONFIG, ...config },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    played.length = 0;
    reported.length = 0;
    missed = [];
    fetchEvents.mockClear();
    vi.stubGlobal("fetch", fetchEvents);
    vi.stubGlobal("Audio", class {
      volume = 1;
      constructor(private readonly url: string) {}
      async play() { played.push(this.url); }
    });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    window.history.replaceState(null, "", "/projects/p1/threads/thr_open");
  });
  afterEach(() => {
    for (const client of clients.splice(0)) client.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("makes no requests while nothing happens", async () => {
    open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchEvents).not.toHaveBeenCalled();
  });

  it("plays a notification once across the windows of one browser", async () => {
    const windows = [open(), open(), open()];
    const event = signal("thr_other");
    for (const client of windows) client.receive(event);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(played).toHaveLength(1);
  });

  it("stays quiet for the thread on screen", async () => {
    open().receive(signal("thr_open", { muteVisibleThread: true }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(played).toEqual([]);
    expect(reported).toEqual([]);
  });

  it("tells the server about the thread on screen only when the server plays the sound", async () => {
    const client = open();
    client.receive(signal("thr_other", { deliveryMode: "server", muteVisibleThread: true }));
    client.receive(signal("thr_open", { deliveryMode: "server", muteVisibleThread: true }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reported).toEqual(["thr_open"]);
    expect(played).toEqual([]);
  });

  it("collects only what it missed after the connection returns", async () => {
    const client = open();
    const heard = signal("thr_other");
    client.receive(heard);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(played).toHaveLength(1);

    missed = [heard.notification];
    await client.catchUp();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(played).toHaveLength(1);

    missed = [heard.notification, signal("thr_third").notification];
    await client.catchUp();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(played).toHaveLength(2);
  });
});
