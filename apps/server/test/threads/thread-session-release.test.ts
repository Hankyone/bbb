import { getThread, threads } from "@bb/db";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callHostOnlineRpc } from "../../src/services/hosts/online-rpc.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

vi.mock("../../src/services/hosts/online-rpc.js", async (original) => ({
  ...(await original<
    typeof import("../../src/services/hosts/online-rpc.js")
  >()),
  callHostOnlineRpc: vi.fn(),
}));

afterEach(() => vi.clearAllMocks());

const socket = () => ({ send: vi.fn(), close: vi.fn() });

describe("thread session handoff", () => {
  it("releases after the last focused client leaves and does not resume on return", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      const provider = harness.deps.providerRegistry.get(thread.providerId)!;
      provider.getThreadInputAvailability = async () => ({
        status: "available",
      });
      vi.mocked(callHostOnlineRpc).mockResolvedValue({ released: true });
      const first = socket();
      const second = socket();
      const target = { kind: "thread-input", threadId: thread.id } as const;
      harness.hub.subscribe(first, target);
      harness.hub.subscribe(second, target);
      harness.hub.unsubscribe(first, target);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(callHostOnlineRpc).not.toHaveBeenCalled();
      harness.hub.unregisterClient(second);
      await vi.waitFor(() =>
        expect(callHostOnlineRpc).toHaveBeenCalledTimes(1),
      );
      expect(callHostOnlineRpc).toHaveBeenCalledWith(
        harness.deps,
        expect.objectContaining({
          command: { type: "thread.release", threadId: thread.id },
        }),
      );
      harness.hub.subscribe(first, target);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(callHostOnlineRpc).toHaveBeenCalledTimes(1);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
    });
  });

  it("waits for active work and retries when the daemon reports background work finished", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      harness.deps.providerRegistry.get(
        thread.providerId,
      )!.getThreadInputAvailability = async () => ({ status: "available" });
      const client = socket();
      const target = { kind: "thread-input", threadId: thread.id } as const;
      harness.hub.subscribe(client, target);
      harness.hub.unsubscribe(client, target);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(callHostOnlineRpc).not.toHaveBeenCalled();
      vi.mocked(callHostOnlineRpc).mockResolvedValueOnce({ released: false });
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();
      harness.hub.notifyThread(thread.id, ["status-changed"]);
      await vi.waitFor(() =>
        expect(callHostOnlineRpc).toHaveBeenCalledTimes(1),
      );
      vi.mocked(callHostOnlineRpc).mockResolvedValue({ released: true });
      harness.hub.notifyThread(thread.id, ["events-appended"]);
      await vi.waitFor(() =>
        expect(callHostOnlineRpc).toHaveBeenCalledTimes(2),
      );
    });
  });

  it("cancels pending release on refocus and ignores providers without exclusive ownership", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      const provider = harness.deps.providerRegistry.get(thread.providerId)!;
      provider.getThreadInputAvailability = async () => ({
        status: "available",
      });
      const client = socket();
      const target = { kind: "thread-input", threadId: thread.id } as const;
      harness.hub.subscribe(client, target);
      harness.hub.unsubscribe(client, target);
      harness.hub.subscribe(client, target);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(callHostOnlineRpc).not.toHaveBeenCalled();
      delete provider.getThreadInputAvailability;
      harness.hub.unsubscribe(client, target);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(callHostOnlineRpc).not.toHaveBeenCalled();
    });
  });

  it("keeps a newer departure pending when an earlier release completes late", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      harness.deps.providerRegistry.get(
        thread.providerId,
      )!.getThreadInputAvailability = async () => ({ status: "available" });
      let finishRelease: (result: { released: boolean }) => void = () => {
        throw new Error("Release has not started");
      };
      vi.mocked(callHostOnlineRpc).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRelease = resolve;
          }),
      );
      const client = socket();
      const target = { kind: "thread-input", threadId: thread.id } as const;
      harness.hub.subscribe(client, target);
      harness.hub.unsubscribe(client, target);
      await vi.waitFor(() =>
        expect(callHostOnlineRpc).toHaveBeenCalledTimes(1),
      );
      harness.hub.subscribe(client, target);
      harness.hub.unsubscribe(client, target);
      vi.mocked(callHostOnlineRpc).mockResolvedValue({ released: true });
      finishRelease({ released: true });
      await vi.waitFor(() =>
        expect(callHostOnlineRpc).toHaveBeenCalledTimes(2),
      );
      harness.hub.notifyThread(thread.id, ["events-appended"]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(callHostOnlineRpc).toHaveBeenCalledTimes(2);
    });
  });

  it("exposes an idle-only release API and refuses active threads without calling the daemon", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      const busy = await harness.app.request(
        `/api/v1/threads/${thread.id}/release`,
        { method: "POST" },
      );
      expect(await busy.json()).toEqual({ released: false });
      expect(callHostOnlineRpc).not.toHaveBeenCalled();
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();
      harness.hub.notifyThread(thread.id, ["status-changed"]);
      vi.mocked(callHostOnlineRpc).mockResolvedValue({ released: true });
      const idle = await harness.app.request(
        `/api/v1/threads/${thread.id}/release`,
        { method: "POST" },
      );
      expect(await idle.json()).toEqual({ released: true });
    });
  });
});
