import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import { machineIconName, resolveMachineIconProvider } from "./MachineLabel";

describe("resolveMachineIconProvider", () => {
  it("uses a provider fallback, not the laptop glyph or another provider's presentation, when an ephemeral machine's provider is not loaded", () => {
    const provider = resolveMachineIconProvider(
      makeHost({
        name: "Sandbox abc123",
        type: "ephemeral",
        machineProviderId: "modal-sandbox",
      }),
      {
        id: "other-provider",
        displayName: "Other",
        icon: "Cloud",
        logoUrl: null,
      },
    );

    expect(provider).not.toBeNull();
    expect(provider?.id).toBe("modal-sandbox");
    expect(provider?.icon).not.toBe("Cloud");
  });
});

describe("machineIconName", () => {
  it("uses the machine's kind and OS icon when no icon is chosen", () => {
    expect(
      machineIconName(
        makeHost({
          name: "Workstation",
          kind: "desktop",
          os: {
            family: "windows",
            id: null,
            idLike: [],
            name: null,
            version: null,
          },
        }),
      ),
    ).toBe("machine:desktop:windows");
  });

  it("prefers a chosen icon over the kind and OS icon", () => {
    expect(
      machineIconName(
        makeHost({
          name: "Windows-Admin",
          kind: "desktop",
          os: {
            family: "windows",
            id: null,
            idLike: [],
            name: null,
            version: null,
          },
          icon: "shield",
        }),
      ),
    ).toBe("ComputerProtection");
  });
});
