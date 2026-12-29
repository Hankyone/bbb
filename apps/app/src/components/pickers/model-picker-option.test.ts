import { describe, expect, it } from "vitest";
import { resolveModelRouteProviderId } from "./model-picker-option";

describe("resolveModelRouteProviderId", () => {
  it("preserves explicit routing metadata", () => {
    expect(
      resolveModelRouteProviderId("cursor/composer-2.5", "cursor-proxy"),
    ).toBe("cursor-proxy");
  });

  it("infers a nested provider from a namespaced model id", () => {
    expect(resolveModelRouteProviderId("cursor/composer-2.5")).toBe("cursor");
    expect(resolveModelRouteProviderId("gpt-5.6-sol")).toBeUndefined();
  });
});
