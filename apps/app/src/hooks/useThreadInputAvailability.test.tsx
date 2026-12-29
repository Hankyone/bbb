// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { useThreadInputAvailability } from "./useThreadInputAvailability";

vi.mock("@/lib/sdk", () => ({
  sdk: { threads: { inputAvailability: vi.fn() } },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("thread ownership check", () => {
  it("blocks while checking, observes release, and never reuses another thread's availability", async () => {
    const { queryClient, wrapper } = createQueryClientTestHarness();
    vi.mocked(sdk.threads.inputAvailability).mockResolvedValue({
      status: "locked",
      message: "Open in another app",
    });
    const { result, rerender } = renderHook(
      ({ id }) => useThreadInputAvailability(id),
      { wrapper, initialProps: { id: "thr_one" } },
    );
    expect(result.current).toBe("Checking session availability…");
    await waitFor(() => expect(result.current).toBe("Open in another app"));
    vi.mocked(sdk.threads.inputAvailability).mockResolvedValue({
      status: "available",
    });
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: ["thread-input-availability", "thr_one"],
      }),
    );
    await waitFor(() => expect(result.current).toBeNull());
    vi.mocked(sdk.threads.inputAvailability).mockResolvedValue({
      status: "locked",
      message: "Second session locked",
    });
    rerender({ id: "thr_two" });
    expect(result.current).toBe("Checking session availability…");
    await waitFor(() => expect(result.current).toBe("Second session locked"));
    queryClient.clear();
  });
});
