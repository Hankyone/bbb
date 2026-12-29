import { describe, expect, it, vi } from "vitest";
import {
  BUILTIN_SIDEBAR,
  T3_SIDEBAR,
  toggleSidebarProvider,
} from "./toggleSidebar";

function preference(value: string, revision = 7) {
  return Response.json({
    preferences: { "sidebar.threadListProvider": { value, revision } },
  });
}

describe("server-backed sidebar toggle", () => {
  it.each([
    [BUILTIN_SIDEBAR, T3_SIDEBAR],
    [T3_SIDEBAR, BUILTIN_SIDEBAR],
    ["__automatic__", BUILTIN_SIDEBAR],
  ])("switches %s to %s using the server revision", async (current, next) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(preference(current))
      .mockResolvedValueOnce(Response.json({}));
    await expect(toggleSidebarProvider(fetchImpl)).resolves.toBe(next);
    expect(fetchImpl).toHaveBeenLastCalledWith(
      "/api/v1/preferences/ui/sidebar.threadListProvider",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: 7, value: next }),
      },
    );
  });
  it("reports concurrent changes instead of claiming success", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(preference(T3_SIDEBAR))
      .mockResolvedValueOnce(new Response(null, { status: 409 }));
    await expect(toggleSidebarProvider(fetchImpl)).rejects.toThrow(
      "Couldn't switch sidebars",
    );
  });
  it("does not write after a failed read", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(toggleSidebarProvider(fetchImpl)).rejects.toThrow(
      "Couldn't read",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
