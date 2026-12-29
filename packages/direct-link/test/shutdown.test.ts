import { describe, expect, it, vi } from "vitest";

const cleanup = vi.fn();

vi.mock("node-datachannel", () => ({
  default: {
    cleanup,
    PeerConnection: class {},
  },
}));

describe("shutdownDirectLinkRuntime", () => {
  it("cleans up the WebRTC runtime once, even when quit paths call it again", async () => {
    const { loadDirectLinkRuntime, shutdownDirectLinkRuntime } = await import(
      "../src/peer.js"
    );
    shutdownDirectLinkRuntime();
    expect(cleanup).not.toHaveBeenCalled();
    await loadDirectLinkRuntime();
    shutdownDirectLinkRuntime();
    shutdownDirectLinkRuntime();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
