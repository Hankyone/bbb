import { describe, expect, it, vi } from "vitest";
import {
  getAppSettings,
  replaceStoredProviderModelCatalog,
  setAppSettings,
  updateHost,
} from "@bb/db";
import { createDeferredPromise } from "@bb/test-helpers";
import {
  hostDaemonServerWsMessageSchema,
  type HostDaemonOnlineRpcRequestMessage,
} from "@bb/host-daemon-contract";
import {
  appendCustomModels,
  listSystemProviderInfos,
  resolveSystemExecutionOptions,
  resolveSystemProviderModels,
} from "../../src/services/system/execution-options.js";
import { ApiError } from "../../src/errors.js";
import { availableModelFixture } from "../helpers/available-models.js";
import { listQueuedCommands } from "../helpers/commands.js";
import {
  registerHostRpcResponder,
  registerProviderHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { advanceUntilSettled } from "../helpers/fake-timers.js";
import { requireRegistration } from "../helpers/provider-model-catalogs.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import {
  createTestProviderRegistry,
  registerFirstPartyProviders,
  configuredAcpProvider,
} from "../helpers/provider-registry.js";
import { createProviderRegistryService } from "../../src/services/providers/provider-registry.js";

const registry = await createTestProviderRegistry();

const INSTALLED_ONLY_PROVIDER_IDS = [
  "acp-opencode",
  "acp-omp",
  "acp-hermes-agent",
  "acp-antigravity",
  "acp-fx",
] as const;

function registerInstalledOnlyProviderFixtures(harness: TestAppHarness): void {
  const pluginId = "provider-acp";
  harness.deps.pluginHostArtifacts.set(pluginId, {
    digest: "a".repeat(64),
    byteLength: 1,
    path: "/unused/provider-acp.mjs",
    generation: "test-provider-discovery",
  });
  for (const providerId of INSTALLED_ONLY_PROVIDER_IDS) {
    const registration = registry.get(providerId);
    if (registration === null) {
      throw new Error(`Missing provider fixture ${providerId}`);
    }
    harness.deps.providerRegistry.register(registration);
  }
}

function providerDiscoveryHealth(installed: boolean) {
  return {
    supported: true as const,
    health: {
      status: installed ? ("ready" as const) : ("not_installed" as const),
      statusMessage: null,
      accountEmail: null,
      planLabel: null,
      installedVersion: null,
      minimumSupportedVersion: null,
      canInstall: false,
      canUpdate: false,
      loginCommand: null,
    },
  };
}

const EXAMPLE_AGENT_SETTING = {
  id: "example-agent",
  displayName: "Example Agent",
  command: "example-agent",
  args: ["acp"],
};

describe("appendCustomModels", () => {
  it("moves superseded Codex sizes into overflow while preserving routes and specialist models", () => {
    const { models, selectedOnlyModels } = appendCustomModels(registry, {
      providerId: "codex",
      customModels: [],
      models: [
        availableModelFixture({ model: "gpt-5.6-sol" }),
        availableModelFixture({ model: "gpt-6-sol", isDefault: true }),
        availableModelFixture({ model: "gpt-6.1-sol" }),
        availableModelFixture({ model: "gpt-6-astra" }),
        availableModelFixture({ model: "gpt-5.6-terra" }),
        availableModelFixture({ model: "gpt-6.1-terra" }),
        availableModelFixture({ model: "gpt-6.10-luna" }),
        availableModelFixture({ model: "gpt-6.9-luna" }),
        availableModelFixture({ model: "azure/gpt-6-sol" }),
        availableModelFixture({ model: "gpt-5.6-cyber" }),
      ],
      selectedOnlyModels: [
        availableModelFixture({ model: "gpt-daybreak-blue-latest" }),
      ],
    });

    expect(models.map((model) => model.model)).toEqual([
      "gpt-6.1-sol",
      "gpt-6-astra",
      "gpt-6.1-terra",
      "gpt-6.10-luna",
      "azure/gpt-6-sol",
      "gpt-5.6-cyber",
    ]);
    expect(
      models.filter((model) => model.isDefault).map((model) => model.model),
    ).toEqual(["gpt-6.1-sol"]);
    expect(selectedOnlyModels.map((model) => model.model)).toEqual([
      "gpt-5.6-sol",
      "gpt-6-sol",
      "gpt-5.6-terra",
      "gpt-6.9-luna",
      "gpt-daybreak-blue-latest",
    ]);
    expect(selectedOnlyModels.find((model) => model.isDefault)?.model).toBe(
      "gpt-6-sol",
    );
  });

  it("uses custom models as the requested provider allowlist", () => {
    const catalogModel = availableModelFixture({
      model: "claude-opus-4-8",
      isDefault: true,
    });

    const { models, selectedOnlyModels } = appendCustomModels(registry, {
      customModels: [
        {
          providerId: "claude-code",
          model: "claude-example-preview[1m]",
          displayName: "Example Preview (1M)",
        },
        { providerId: "pi", model: "anthropic/claude-example-preview" },
      ],
      models: [catalogModel],
      providerId: "claude-code",
      selectedOnlyModels: [],
    });

    expect(models.map((model) => model.model)).toEqual([
      "claude-example-preview[1m]",
    ]);
    expect(models[0]).toMatchObject({
      id: "claude-example-preview[1m]",
      displayName: "Example Preview (1M)",
      routeProviderId: "claude-example-preview[1m]",
      defaultReasoningEffort: "medium",
      isDefault: false,
    });
    expect(selectedOnlyModels).toEqual([]);
  });

  it("advertises the full reasoning ladder for claude-code custom models", () => {
    const { models } = appendCustomModels(registry, {
      customModels: [
        { providerId: "claude-code", model: "claude-example-preview" },
      ],
      models: [],
      providerId: "claude-code",
      selectedOnlyModels: [],
    });

    expect(
      models[0].supportedReasoningEfforts.map(
        (effort) => effort.reasoningEffort,
      ),
    ).toEqual(["low", "medium", "high", "xhigh", "ultracode", "max"]);
  });

  it("uses the provider reasoning ladder for codex and pi custom models", () => {
    const { models: codexModels } = appendCustomModels(registry, {
      customModels: [{ providerId: "codex", model: "custom-model" }],
      models: [],
      providerId: "codex",
      selectedOnlyModels: [],
    });
    expect(
      codexModels[0].supportedReasoningEfforts.map(
        (effort) => effort.reasoningEffort,
      ),
    ).toEqual(["none", "low", "medium", "high", "xhigh", "max", "ultra"]);
    expect(codexModels[0].defaultReasoningEffort).toBe("medium");

    const { models: piModels } = appendCustomModels(registry, {
      customModels: [{ providerId: "pi", model: "custom-model" }],
      models: [],
      providerId: "pi",
      selectedOnlyModels: [],
    });
    expect(
      piModels[0].supportedReasoningEfforts.map(
        (effort) => effort.reasoningEffort,
      ),
    ).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    expect(piModels[0].defaultReasoningEffort).toBe("medium");
  });

  it("appends dynamic ACP custom models with the agent-managed effort", () => {
    const { models } = appendCustomModels(registry, {
      customModels: [
        {
          providerId: "acp-opencode",
          model: "my-proxy/custom-model",
          displayName: "My Proxy Custom Model",
        },
      ],
      models: [],
      providerId: "acp-opencode",
      selectedOnlyModels: [],
    });

    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      id: "my-proxy/custom-model",
      displayName: "My Proxy Custom Model",
      defaultReasoningEffort: "medium",
      isDefault: false,
    });
    expect(
      models[0].supportedReasoningEfforts.map(
        (effort) => effort.reasoningEffort,
      ),
    ).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("carries a configured submenu to both appended and catalog models", () => {
    const { models } = appendCustomModels(registry, {
      customModels: [
        {
          providerId: "pi",
          model: "refuseless/glm-5.3-abliterated",
          submenu: "Uncensored",
        },
        { providerId: "pi", model: "cursor/composer-2.5", submenu: "Cursor" },
        { providerId: "pi", model: "xai-auth/grok-4.7" },
      ],
      models: [availableModelFixture({ model: "cursor/composer-2.5" })],
      providerId: "pi",
      selectedOnlyModels: [],
    });

    expect(models.map((model) => [model.model, model.submenu ?? null])).toEqual(
      [
        ["cursor/composer-2.5", "Cursor"],
        ["refuseless/glm-5.3-abliterated", "Uncensored"],
        ["xai-auth/grok-4.7", null],
      ],
    );
  });

  it("keeps catalog metadata when a custom model id collides", () => {
    const catalogModel = availableModelFixture({ model: "claude-opus-4-8" });

    const { models } = appendCustomModels(registry, {
      customModels: [
        {
          providerId: "claude-code",
          model: "claude-opus-4-8",
          displayName: "Shadowed",
        },
      ],
      models: [catalogModel],
      providerId: "claude-code",
      selectedOnlyModels: [],
    });

    expect(models).toEqual([
      {
        ...catalogModel,
        displayName: "Shadowed",
        routeProviderId: "claude-opus-4-8",
      },
    ]);
  });

  it("adds routing metadata and configured labels to catalog matches", () => {
    const catalogModel = {
      ...availableModelFixture({ model: "cursor/composer-2.5" }),
      displayName: "Catalog Composer",
    };

    const { models } = appendCustomModels(registry, {
      customModels: [
        {
          providerId: "pi",
          model: "cursor/composer-2.5",
          displayName: "Composer 2.5",
        },
      ],
      models: [catalogModel],
      providerId: "pi",
      selectedOnlyModels: [],
    });

    expect(models).toEqual([
      expect.objectContaining({
        model: "cursor/composer-2.5",
        displayName: "Composer 2.5",
        routeProviderId: "cursor",
      }),
    ]);
  });

  it("promotes a selected-only catalog entry instead of synthesizing one", () => {
    const retiredModel = availableModelFixture({
      model: "claude-opus-4-6",
      reasoningLevels: ["low", "medium"],
    });

    const { models, selectedOnlyModels } = appendCustomModels(registry, {
      customModels: [
        {
          providerId: "claude-code",
          model: "claude-opus-4-6",
          displayName: "Ignored",
        },
      ],
      models: [],
      providerId: "claude-code",
      selectedOnlyModels: [retiredModel],
    });

    // The catalog's accurate capabilities win while configured presentation
    // metadata stays authoritative in the curated picker.
    expect(models).toEqual([
      {
        ...retiredModel,
        displayName: "Ignored",
        routeProviderId: "claude-opus-4-6",
      },
    ]);
    expect(selectedOnlyModels).toEqual([]);
  });

  it("ignores duplicate custom entries for the same model id", () => {
    const { models } = appendCustomModels(registry, {
      customModels: [
        {
          providerId: "claude-code",
          model: "claude-example-preview",
          displayName: "First",
        },
        {
          providerId: "claude-code",
          model: "claude-example-preview",
          displayName: "Second",
        },
      ],
      models: [],
      providerId: "claude-code",
      selectedOnlyModels: [],
    });

    expect(models).toHaveLength(1);
    expect(models[0].displayName).toBe("First");
  });
});

describe("resolveSystemExecutionOptions", () => {
  it("keeps an unavailable provider in the roster and returns its picker error without probing it", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        await registerFirstPartyProviders(harness.deps.providerRegistry, {
          excludePluginIds: ["provider-acp"],
          unavailablePluginIds: ["provider-codex"],
        });
        const { host } = seedHostSession(harness.deps, {
          id: "host-execution-options-unavailable-provider",
        });

        const response = await resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "codex",
        });

        expect(response.providers[0]).toEqual(
          expect.objectContaining({ id: "codex", available: false }),
        );
        expect(response.models).toEqual([]);
        expect(response.selectedOnlyModels).toEqual([]);
        expect(response.modelLoadError).toEqual({
          providerId: "codex",
          code: "provider_unavailable",
          detail: null,
        });
      },
    );
  });

  it("includes installed plugin providers and sends their launch spec when loading models", async () => {
    await withTestHarness({}, async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-execution-options-known-acp-installed",
      });
      const catalogModel = availableModelFixture({
        model: "opencode/default",
      });
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            return {
              ok: true,
              result: providerDiscoveryHealth(
                request.command.providerId === "acp-opencode",
              ),
            };
          }
          if (request.command.type === "provider.list_models") {
            return {
              ok: true,
              result: {
                models: [catalogModel],
                selectedOnlyModels: [],
              },
            };
          }
          throw new Error(`Unexpected RPC command ${request.command.type}`);
        },
      });

      const response = await resolveSystemExecutionOptions(harness.deps, {
        hostId: host.id,
        providerId: "acp-opencode",
      });

      expect(response.providers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "acp-opencode",
            displayName: "opencode",
            available: true,
          }),
        ]),
      );
      expect(response.models).toEqual([catalogModel]);
      expect(
        responder.requests.filter(
          (request) => request.command.type === "provider.health",
        ),
      ).toHaveLength(5);
      const modelRequest = responder.requests.find(
        (request) => request.command.type === "provider.list_models",
      );
      expect(modelRequest?.command).toMatchObject({
        type: "provider.list_models",
        providerId: "acp-opencode",
        bridgeLaunch: {
          providerOptions: {
            acpLaunchSpec: {
              displayName: "opencode",
              command: "opencode",
              args: ["acp"],
              env: {},
            },
          },
        },
      });
    });
  });

  it("omits installed-only providers that their bridge reports missing", async () => {
    await withTestHarness({}, async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-execution-options-known-acp-missing",
      });
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected RPC command ${request.command.type}`);
          }
          return {
            ok: true,
            result: providerDiscoveryHealth(false),
          };
        },
      });

      const providers = await listSystemProviderInfos(harness.deps, {
        hostId: host.id,
      });

      expect(providers.map((provider) => provider.id)).not.toContain(
        "acp-opencode",
      );
    });
  });

  it("skips provider discovery while the host is suspended", async () => {
    await withTestHarness({}, async (harness) => {
      const warn = vi.fn();
      harness.deps.logger = { ...harness.deps.logger, warn };
      const host = seedHost(harness.deps, {
        id: "host-execution-options-suspended",
      });
      updateHost(harness.db, harness.hub, host.id, {
        phase: "suspended",
        suspendedAt: 123,
      });
      const request = vi.spyOn(harness.hub, "requestHostOnlineRpc");

      const response = await resolveSystemExecutionOptions(harness.deps, {
        hostId: host.id,
        providerId: "codex",
      });

      expect(response.providers.map((provider) => provider.id)).toEqual([
        "codex",
        "claude-code",
        "pi",
        "acp-grok",
      ]);
      expect(response.modelLoadError).toEqual({
        providerId: "codex",
        code: "failed",
        detail: "Host is suspended",
      });
      expect(request).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it("spends one command timeout across installed-only provider discovery", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        registerInstalledOnlyProviderFixtures(harness);
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-execution-options-provider-discovery-budget",
        });
        let pendingProviders: ReturnType<
          typeof listSystemProviderInfos
        > | null = null;
        vi.useFakeTimers();
        try {
          let settled = false;
          pendingProviders = listSystemProviderInfos(harness.deps, {
            hostId: host.id,
          }).then((providers) => {
            settled = true;
            return providers;
          });

          await vi.advanceTimersByTimeAsync(0);
          expect(listQueuedCommands(harness, "provider.health")).toHaveLength(
            3,
          );
          await vi.advanceTimersByTimeAsync(29_999);
          expect(settled).toBe(false);

          const providers = await advanceUntilSettled(pendingProviders, 1);
          expect(settled).toBe(true);
          expect(listQueuedCommands(harness, "provider.health")).toHaveLength(
            6,
          );
          expect(providers.map((provider) => provider.id)).not.toContain(
            "acp-opencode",
          );
        } finally {
          harness.hub.unregisterDaemon(session.id);
          vi.useRealTimers();
          await pendingProviders?.catch(() => undefined);
        }
      },
    );
  });

  it.each([
    {
      name: "status returns 502",
      failStatusRequest: false,
    },
    {
      name: "status throws 504",
      failStatusRequest: true,
    },
  ])(
    "keeps always-visible and custom providers when installed-only provider $name",
    async ({ failStatusRequest }) => {
      await withTestHarness(
        {
          extraProviders: [await configuredAcpProvider(EXAMPLE_AGENT_SETTING)],
        },
        async (harness) => {
          const warn = vi.fn();
          harness.deps.logger = { ...harness.deps.logger, warn };
          const { host, session } = seedHostSession(harness.deps, {
            id: `host-execution-options-known-acp-status-fails-${failStatusRequest}`,
          });
          const catalogModel = availableModelFixture({ model: "gpt-5.5" });
          const responder = registerHostRpcResponder(harness, {
            hostId: host.id,
            sessionId: session.id,
            handle: (request) => {
              if (request.command.type === "provider.health") {
                return {
                  ok: false,
                  errorCode: "host_unavailable",
                  errorMessage: "Host is not connected",
                };
              }
              if (request.command.type === "provider.list_models") {
                return {
                  ok: true,
                  result: {
                    models: [catalogModel],
                    selectedOnlyModels: [],
                  },
                };
              }
              throw new Error(`Unexpected RPC command ${request.command.type}`);
            },
          });
          if (failStatusRequest) {
            const requestHostOnlineRpc = harness.hub.requestHostOnlineRpc.bind(
              harness.hub,
            );
            vi.spyOn(harness.hub, "requestHostOnlineRpc").mockImplementation(
              async (args) => {
                if (args.message.command.type === "provider.health") {
                  throw new ApiError(
                    504,
                    "command_timeout",
                    "Timed out waiting for command result",
                  );
                }
                return requestHostOnlineRpc(args);
              },
            );
          }

          const response = await resolveSystemExecutionOptions(harness.deps, {
            hostId: host.id,
            providerId: "codex",
          });

          expect(response.providers).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: "codex" }),
              expect.objectContaining({ id: "acp-example-agent" }),
            ]),
          );
          expect(
            response.providers.map((provider) => provider.id),
          ).not.toContain("acp-opencode");
          expect(response.models).toEqual([catalogModel]);
          expect(response.modelLoadError).toBeNull();
          expect(
            responder.requests.filter(
              (request) => request.command.type === "provider.health",
            ),
          ).toHaveLength(failStatusRequest ? 0 : 5);
          expect(
            responder.requests.filter(
              (request) => request.command.type === "provider.list_models",
            ),
          ).toHaveLength(1);
          const statusWarning = warn.mock.calls.find(
            ([fields, message]) =>
              message === "Failed to resolve installed-only provider status" &&
              fields.providerId === "acp-opencode",
          );
          expect(statusWarning).toBeDefined();
          expect(statusWarning?.[0]).toMatchObject({
            errorCode: failStatusRequest
              ? "command_timeout"
              : "host_unavailable",
            errorMessage: failStatusRequest
              ? "Timed out waiting for command result"
              : "Host is not connected",
            errorStatus: failStatusRequest ? 504 : 502,
            hostId: host.id,
          });
          expect(statusWarning?.[0]).not.toHaveProperty("err");
        },
      );
    },
  );

  it("applies the provider discovery fallback to every concurrent reader", async () => {
    await withTestHarness({}, async (harness) => {
      const warn = vi.fn();
      harness.deps.logger = { ...harness.deps.logger, warn };
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-execution-options-shared-provider-fallback",
      });
      let releaseHealthFailure = (): void => {};
      const healthFailure = new Promise<HostRpcHandlerResult>((resolve) => {
        releaseHealthFailure = () =>
          resolve({
            ok: false,
            errorCode: "host_unavailable",
            errorMessage: "Host is not connected",
          });
      });
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected RPC command ${request.command.type}`);
          }
          return healthFailure;
        },
      });

      const first = listSystemProviderInfos(harness.deps, { hostId: host.id });
      await vi.waitFor(() => {
        expect(responder.requests.length).toBeGreaterThan(0);
      });
      const second = listSystemProviderInfos(harness.deps, {
        hostId: host.id,
      });
      releaseHealthFailure();

      const [firstProviders, secondProviders] = await Promise.all([
        first,
        second,
      ]);
      expect(secondProviders).toEqual(firstProviders);
      const healthProviderIds = responder.requests.map((request) => {
        if (request.command.type !== "provider.health") {
          throw new Error(`Unexpected RPC command ${request.command.type}`);
        }
        return request.command.providerId;
      });
      expect(new Set(healthProviderIds).size).toBe(healthProviderIds.length);
      expect(warn).toHaveBeenCalled();
    });
  });

  it("keeps another host's provider answers when one host probe fails", async () => {
    await withTestHarness({}, async (harness) => {
      const healthy = seedHostSession(harness.deps, {
        id: "host-provider-cache-healthy",
      });
      const healthyResponder = registerHostRpcResponder(harness, {
        hostId: healthy.host.id,
        sessionId: healthy.session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected RPC command ${request.command.type}`);
          }
          return {
            ok: true,
            result: providerDiscoveryHealth(true),
          };
        },
      });
      await listSystemProviderInfos(harness.deps, {
        hostId: healthy.host.id,
      });
      const healthyProbeCount = healthyResponder.requests.length;
      expect(healthyProbeCount).toBeGreaterThan(0);

      const failing = seedHostSession(harness.deps, {
        id: "host-provider-cache-failing",
      });
      registerHostRpcResponder(harness, {
        hostId: failing.host.id,
        sessionId: failing.session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected RPC command ${request.command.type}`);
          }
          return {
            ok: false,
            errorCode: "host_unavailable",
            errorMessage: "Host is not connected",
          };
        },
      });
      await listSystemProviderInfos(harness.deps, {
        hostId: failing.host.id,
      });
      await listSystemProviderInfos(harness.deps, {
        hostId: healthy.host.id,
      });

      expect(healthyResponder.requests).toHaveLength(healthyProbeCount);
    });
  });

  it("lists an offline host's last known models instead of an error", async () => {
    await withTestHarness({}, async (harness) => {
      const host = seedHost(harness.deps, { id: "host-offline-last-known" });
      const stored = availableModelFixture({ model: "gpt-stored" });
      replaceStoredProviderModelCatalog(harness.db, {
        row: {
          hostId: host.id,
          providerId: "codex",
          scopeKey: "",
          fingerprint: "an-older-launch",
          modelsJson: JSON.stringify([stored]),
          selectedOnlyModelsJson: "[]",
          fetchedAt: 1,
        },
        pruneWorkspaceRowsFetchedBefore: null,
      });

      const response = await resolveSystemExecutionOptions(harness.deps, {
        hostId: host.id,
        providerId: "codex",
      });

      expect(response.models).toEqual([stored]);
      expect(response.modelLoadError).toBeNull();
    });
  });

  it("still reports an offline host with no saved models", async () => {
    await withTestHarness({}, async (harness) => {
      const host = seedHost(harness.deps, { id: "host-offline-never-seen" });

      const response = await resolveSystemExecutionOptions(harness.deps, {
        hostId: host.id,
        providerId: "codex",
      });

      expect(response.models).toEqual([]);
      expect(response.modelLoadError).toMatchObject({
        providerId: "codex",
        detail: "Host is not connected",
      });
    });
  });

  it("keeps configured providers and custom models when no host can be resolved", async () => {
    await withTestHarness(
      {
        extraProviders: [await configuredAcpProvider(EXAMPLE_AGENT_SETTING)],
        customModels: [
          {
            providerId: "codex",
            model: "gpt-custom",
            displayName: "Custom GPT",
          },
        ],
      },
      async (harness) => {
        const warn = vi.fn();
        harness.deps.logger = { ...harness.deps.logger, warn };
        const response = await resolveSystemExecutionOptions(harness.deps, {
          providerId: "codex",
        });

        expect(response.providers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: "codex" }),
            expect.objectContaining({ id: "acp-example-agent" }),
          ]),
        );
        expect(response.providers.map((provider) => provider.id)).not.toContain(
          "acp-opencode",
        );
        expect(response.models).toEqual([
          expect.objectContaining({
            model: "gpt-custom",
            displayName: "Custom GPT",
          }),
        ]);
        expect(response.modelLoadError).toEqual({
          providerId: "codex",
          code: "failed",
          detail: "Local host daemon is not initialized",
        });
        const hostLookupWarning = warn.mock.calls.find(
          ([, message]) =>
            message === "Failed to resolve host for provider discovery",
        );
        expect(hostLookupWarning).toBeDefined();
        expect(hostLookupWarning?.[0]).toMatchObject({
          errorCode: "host_unavailable",
          errorMessage: "Local host daemon is not initialized",
          errorStatus: 502,
        });
        expect(hostLookupWarning?.[0]).not.toHaveProperty("err");
      },
    );
  });

  it("keeps custom models selectable when the provider model list fails to load", async () => {
    await withTestHarness(
      {
        customModels: [
          {
            providerId: "claude-code",
            model: "claude-example-preview",
            displayName: "Example Preview",
          },
        ],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-execution-options-model-load-error",
        });
        registerProviderHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          modelErrorsByProviderId: {
            "claude-code": {
              errorCode: "provider_rpc_error",
              errorMessage: "Provider failed",
            },
          },
        });

        const response = await resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
        });

        expect(response.modelLoadError).toEqual({
          providerId: "claude-code",
          code: "failed",
          detail: "Provider failed",
        });
        // A configured list remains authoritative even when discovery falls
        // back to a provisional catalog.
        expect(response.models.map((model) => model.model)).toEqual([
          "claude-example-preview",
        ]);
        expect(response.selectedOnlyModels).toEqual([]);
      },
    );
  });

  it("hides custom models while streamer mode is on and restores them when it is off", async () => {
    await withTestHarness(
      {
        customModels: [
          {
            providerId: "claude-code",
            model: "claude-example-preview",
            displayName: "Example Preview",
          },
        ],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-execution-options-streamer-mode",
        });
        const catalogModel = availableModelFixture({ model: "claude-opus-5" });
        const responder = registerProviderHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          modelsByProviderId: {
            "claude-code": { models: [catalogModel], selectedOnlyModels: [] },
          },
        });
        const listModelIds = async () =>
          (
            await resolveSystemExecutionOptions(harness.deps, {
              hostId: host.id,
              providerId: "claude-code",
            })
          ).models.map((model) => model.model);

        expect(await listModelIds()).toEqual(["claude-example-preview"]);

        setAppSettings(harness.db, {
          ...getAppSettings(harness.db),
          streamerMode: true,
        });
        expect(await listModelIds()).toEqual(["claude-opus-5"]);

        setAppSettings(harness.db, {
          ...getAppSettings(harness.db),
          streamerMode: false,
        });
        expect(await listModelIds()).toEqual(["claude-example-preview"]);
        // The toggle filters after the memoized probe, so it never re-probes
        // the daemon.
        expect(
          responder.requests.filter(
            (request) => request.command.type === "provider.list_models",
          ),
        ).toHaveLength(1);
      },
    );
  });

  it("keeps custom models in the thread-create default catalog while streamer mode is on", async () => {
    await withTestHarness(
      {
        customModels: [
          { providerId: "claude-code", model: "claude-example-preview" },
        ],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-provider-models-streamer-mode",
        });
        registerProviderHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          modelsByProviderId: {
            "claude-code": { models: [], selectedOnlyModels: [] },
          },
        });
        setAppSettings(harness.db, {
          ...getAppSettings(harness.db),
          streamerMode: true,
        });

        const catalog = await resolveSystemProviderModels(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
        });

        expect(catalog.models.map((model) => model.model)).toEqual([
          "claude-example-preview",
        ]);
      },
    );
  });

  it("serves a provider's declared fallback models when the model probe fails transiently", async () => {
    await withTestHarness({}, async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-execution-options-provisional",
      });
      const base = requireRegistration(harness, "claude-code");
      harness.deps.providerRegistry.register({
        ...base,
        info: { ...base.info, id: "fallback-probe" },
        fallbackModels: [
          availableModelFixture({ model: "fallback-a", isDefault: true }),
          availableModelFixture({ model: "fallback-b" }),
        ],
      });
      registerProviderHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        modelErrorsByProviderId: {
          "fallback-probe": {
            errorCode: "command_timeout",
            errorMessage: "Model probe timed out",
          },
        },
      });

      const response = await resolveSystemExecutionOptions(harness.deps, {
        hostId: host.id,
        providerId: "fallback-probe",
      });

      expect(response.modelLoadError).toEqual({
        providerId: "fallback-probe",
        code: "timeout",
        detail: "Model probe timed out",
      });
      expect(response.models.map((model) => model.model)).toEqual([
        "fallback-a",
        "fallback-b",
      ]);
    });
  });

  it.each([
    ["auth required", "auth_required"],
    ["missing executable", "missing_executable"],
  ] as const)(
    "offers no provisional Claude models for %s setup failures",
    async (_name, errorCode) => {
      await withTestHarness({}, async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: `host-execution-options-claude-${errorCode}`,
        });
        registerProviderHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          modelErrorsByProviderId: {
            "claude-code": {
              errorCode,
              errorMessage: "Claude Code is not usable",
            },
          },
        });

        const response = await resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
        });

        expect(response.modelLoadError).toEqual({
          providerId: "claude-code",
          code: errorCode,
          detail: "Claude Code is not usable",
        });
        expect(response.models).toEqual([]);
      });
    },
  );

  it("lists a configured ACP agent and sends its launch spec when loading models", async () => {
    await withTestHarness(
      {
        extraProviders: [
          await configuredAcpProvider({
            id: "example-agent",
            displayName: "Example Agent",
            command: "example-agent",
            args: ["acp", "--stdio"],
            env: { EXAMPLE_TOKEN: "test-token" },
            cwd: "/tmp/example-agent",
            modelCli: {
              listArgs: ["models", "--json"],
              selectFlag: "--model",
              primaryModels: ["example/default"],
            },
          }),
        ],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-execution-options-custom-acp",
        });
        const catalogModel = availableModelFixture({
          model: "example/default",
        });
        const responder = registerProviderHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          modelsByProviderId: {
            "acp-example-agent": {
              models: [catalogModel],
              selectedOnlyModels: [],
            },
          },
        });

        const response = await resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "acp-example-agent",
        });

        expect(response.providers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: "acp-example-agent",
              displayName: "Example Agent",
              available: true,
              composerActions: [
                { kind: "skills", trigger: "/" },
                { kind: "skills", trigger: "$" },
              ],
              capabilities: expect.objectContaining({
                supportsFork: false,
                supportsServiceTier: true,
                permissionModes: ["accept-edits", "full"],
              }),
            }),
          ]),
        );
        expect(response.models).toEqual([catalogModel]);
        expect(response.selectedOnlyModels).toEqual([]);
        expect(response.modelLoadError).toBeNull();
        expect(
          responder.requests.filter(
            (request) => request.command.type === "provider.health",
          ),
        ).toHaveLength(5);
        const modelRequest = responder.requests.find(
          (request) => request.command.type === "provider.list_models",
        );
        expect(modelRequest?.command).toMatchObject({
          type: "provider.list_models",
          providerId: "acp-example-agent",
          bridgeLaunch: {
            providerOptions: {
              acpLaunchSpec: {
                displayName: "Example Agent",
                command: "example-agent",
                args: ["acp", "--stdio"],
                env: { EXAMPLE_TOKEN: "test-token" },
                cwd: "/tmp/example-agent",
                modelCli: {
                  listArgs: ["models", "--json"],
                  selectFlag: "--model",
                  primaryModels: ["example/default"],
                },
              },
            },
          },
        });
      },
    );
  });

  it("waits for plugin provider registrations before answering with an empty registry", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        const registry = createProviderRegistryService({
          deferRegistrationsSettled: true,
        });
        harness.deps.providerRegistry = registry;
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-execution-options-boot-window",
        });
        registerProviderHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
        });

        const providersPromise = listSystemProviderInfos(harness.deps, {});
        await registerFirstPartyProviders(registry);
        registry.markRegistrationsSettled();

        expect((await providersPromise).map((provider) => provider.id)).toEqual(
          ["codex", "claude-code", "pi", "acp-grok"],
        );
      },
    );
  });

  it("answers a provider-scoped picker request before unrelated plugins finish loading", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        const registry = createProviderRegistryService({
          deferRegistrationsSettled: true,
        });
        harness.deps.providerRegistry = registry;
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-execution-options-provider-ready",
        });
        registerProviderHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
        });

        const optionsPromise = resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "pi",
        });
        await registerFirstPartyProviders(registry, {
          excludePluginIds: [
            "provider-acp",
            "provider-claude-code",
            "provider-codex",
          ],
          artifacts: harness.deps.pluginHostArtifacts,
        });

        const response = await optionsPromise;
        expect(response.providers.map((provider) => provider.id)).toEqual([
          "pi",
        ]);
        expect(response.modelLoadError).toBeNull();

        registry.markRegistrationsSettled();
      },
    );
  });

  it("returns no models for an unknown provider instead of the first provider's catalog", async () => {
    await withTestHarness({}, async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-execution-options-unknown-provider",
      });
      const responder = registerProviderHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
      });

      const response = await resolveSystemExecutionOptions(harness.deps, {
        hostId: host.id,
        providerId: "totally-not-a-provider",
      });

      expect(response.models).toEqual([]);
      expect(response.selectedOnlyModels).toEqual([]);
      expect(
        responder.requests.filter(
          (request) => request.command.type === "provider.list_models",
        ),
      ).toEqual([]);
    });
  });

  it.each([
    ["missing executable", "missing_executable", "missing_executable"],
    ["auth required", "auth_required", "auth_required"],
    ["launch failure", "command_failed", "failed"],
  ] as const)(
    "surfaces a configured ACP agent's model-load %s error under its own identity",
    async (_name, hostErrorCode, expectedCode) => {
      await withTestHarness(
        {
          extraProviders: [
            await configuredAcpProvider({
              id: "broken-agent",
              displayName: "Broken Agent",
              command: "broken-agent",
            }),
          ],
        },
        async (harness) => {
          const { host, session } = seedHostSession(harness.deps, {
            id: `host-execution-options-${hostErrorCode}`,
          });
          registerProviderHostRpcResponder(harness, {
            hostId: host.id,
            sessionId: session.id,
            modelErrorsByProviderId: {
              "acp-broken-agent": {
                errorCode: hostErrorCode,
                errorMessage: "model list failed",
              },
            },
          });

          const response = await resolveSystemExecutionOptions(harness.deps, {
            hostId: host.id,
            providerId: "acp-broken-agent",
          });

          expect(response.modelLoadError).toEqual({
            providerId: "acp-broken-agent",
            code: expectedCode,
            detail: "model list failed",
          });
          expect(response.providers).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                id: "acp-broken-agent",
                displayName: "Broken Agent",
              }),
            ]),
          );
        },
      );
    },
  );
});

function registerHeldModelListResponder(
  harness: TestAppHarness,
  args: { hostId: string; sessionId: string; modelId: string },
): {
  requests: HostDaemonOnlineRpcRequestMessage[];
  release(): void;
} {
  const requests: HostDaemonOnlineRpcRequestMessage[] = [];
  harness.hub.registerDaemon(args.sessionId, args.hostId, {
    close() {},
    send(data: string) {
      const message = hostDaemonServerWsMessageSchema.parse(JSON.parse(data));
      if (
        message.type === "provider-session-policy.replace" ||
        message.type === "server-routes.replace"
      )
        return;
      if (message.type !== "host-rpc.request") {
        throw new Error(`Unexpected daemon websocket message ${message.type}`);
      }
      if (message.command.type === "provider.health") {
        harness.hub.recordHostOnlineRpcResponse({
          sessionId: args.sessionId,
          message: {
            type: "host-rpc.response",
            requestId: message.requestId,
            commandType: message.command.type,
            ok: true,
            result: providerDiscoveryHealth(false),
          },
        });
        return;
      }
      if (message.command.type !== "provider.list_models") {
        throw new Error(`Unexpected RPC command ${message.command.type}`);
      }
      requests.push(message);
    },
  });
  return {
    requests,
    release() {
      for (const request of requests) {
        harness.hub.recordHostOnlineRpcResponse({
          sessionId: args.sessionId,
          message: {
            type: "host-rpc.response",
            requestId: request.requestId,
            commandType: "provider.list_models",
            ok: true,
            result: {
              models: [availableModelFixture({ model: args.modelId })],
              selectedOnlyModels: [],
            },
          },
        });
      }
    },
  };
}

function seedEnvironmentPath(
  harness: TestAppHarness,
  args: { hostId: string; path: string },
): string {
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: args.hostId,
    path: args.path,
  });
  return seedEnvironment(harness.deps, {
    hostId: args.hostId,
    projectId: project.id,
    path: args.path,
  }).id;
}

describe("resolveSystemExecutionOptions provider model catalog", () => {
  it("serves a host-scoped catalog to every environment on the host from one probe without the workspace path", async () => {
    await withTestHarness({}, async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-model-memo-shared",
      });
      const catalogModel = availableModelFixture({ model: "claude-opus-5" });
      const responder = registerProviderHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        modelsByProviderId: {
          "claude-code": { models: [catalogModel], selectedOnlyModels: [] },
        },
      });
      const environmentA = seedEnvironmentPath(harness, {
        hostId: host.id,
        path: "/tmp/memo-workspace-a",
      });
      const environmentB = seedEnvironmentPath(harness, {
        hostId: host.id,
        path: "/tmp/memo-workspace-b",
      });

      const responses = [
        await resolveSystemExecutionOptions(harness.deps, {
          environmentId: environmentA,
          providerId: "claude-code",
        }),
        await resolveSystemExecutionOptions(harness.deps, {
          environmentId: environmentB,
          providerId: "claude-code",
        }),
        await resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
        }),
      ];

      for (const response of responses) {
        expect(response.models).toEqual([catalogModel]);
        expect(response.modelLoadError).toBeNull();
      }
      const modelListCommands = responder.requests
        .map((request) => request.command)
        .filter((command) => command.type === "provider.list_models");
      expect(modelListCommands).toHaveLength(1);
      expect(modelListCommands[0]).not.toHaveProperty("cwd");
    });
  });

  it("shares one in-flight probe between concurrent readers", async () => {
    await withTestHarness({}, async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-model-memo-inflight",
      });
      const responder = registerHeldModelListResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        modelId: "gpt-5",
      });

      const pending = Promise.all([
        resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "codex",
        }),
        resolveSystemExecutionOptions(harness.deps, {
          hostId: host.id,
          providerId: "codex",
        }),
      ]);
      await vi.waitFor(() => {
        expect(responder.requests.length).toBeGreaterThan(0);
      });
      responder.release();
      const [first, second] = await pending;

      expect(first.models.map((model) => model.model)).toEqual(["gpt-5"]);
      expect(second.models).toEqual(first.models);
      expect(
        responder.requests.filter(
          (request) => request.command.type === "provider.list_models",
        ),
      ).toHaveLength(1);
    });
  });

  it("serves expired installed-only answers without waiting and revalidates each provider once in the background", async () => {
    await withTestHarness({}, async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(1_800_000_000_000);
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-installed-only-serve-stale",
        });
        const heldHealth = createDeferredPromise<void>();
        let expired = false;
        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: async (request) => {
            if (request.command.type !== "provider.health") {
              throw new Error(`Unexpected RPC command ${request.command.type}`);
            }
            const opencode = request.command.providerId === "acp-opencode";
            if (expired && opencode) {
              await heldHealth.promise;
            }
            return {
              ok: true,
              result: providerDiscoveryHealth(!expired && opencode),
            };
          },
        });
        const healthCount = () => responder.requests.length;
        const listIds = async () =>
          (
            await listSystemProviderInfos(harness.deps, { hostId: host.id })
          ).map((provider) => provider.id);
        expect(await listIds()).toContain("acp-opencode");
        const probeCount = healthCount();
        expect(probeCount).toBeGreaterThan(1);

        vi.setSystemTime(1_800_000_000_000 + 5 * 60_000);
        expired = true;
        expect(await listIds()).toContain("acp-opencode");
        await vi.waitFor(() => {
          expect(healthCount()).toBe(2 * probeCount);
        });
        expect(await listIds()).toContain("acp-opencode");
        expect(healthCount()).toBe(2 * probeCount);

        heldHealth.resolve();
        await vi.waitFor(async () => {
          expect(await listIds()).not.toContain("acp-opencode");
        });
        expect(healthCount()).toBe(2 * probeCount);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
