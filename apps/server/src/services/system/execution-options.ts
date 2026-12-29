import type {
  SystemExecutionOptionsModelLoadErrorCode,
  SystemExecutionOptionsModelLoadError,
  SystemExecutionOptionsQuery,
  SystemExecutionOptionsResponse,
  SystemProvidersQuery,
} from "@bb/server-contract";
import { type CustomProviderModel } from "@bb/config/bb-app-managed-config";
import {
  reasoningEffortsForLevels,
  type AvailableModel,
  type ProviderInfo,
} from "@bb/domain";
import { getAppSettings } from "@bb/db";
import type { HostDaemonBridgeLaunch } from "@bb/host-daemon-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { getHostPermissionCeiling } from "../hosts/permission-ceiling.js";
import {
  requireConnectedHostSession,
  requireEnvironment,
  requireProject,
} from "../lib/entity-lookup.js";
import { expectedFallbackErrorLogFields } from "../lib/error-log-fields.js";
import { isSuspendedHostUnavailableError } from "../lib/lifecycle-api-errors.js";
import { projectCheckoutPathOnHost } from "../projects/project-workspace.js";
import {
  createProviderListingBudget,
  type ProviderListingBudget,
} from "../providers/native-roots.js";
import {
  toProviderModelCatalogFailureCode,
  toProviderModelCatalogFailureDetail,
  type ProviderModelCatalogAccess,
} from "../providers/provider-model-catalog-store.js";
import type {
  ProviderHealthCacheKey,
  ProviderRegistration,
  ProviderRegistryService,
} from "../providers/provider-registry.js";
import { getSupportedReasoningLevelsForProvider } from "../threads/thread-reasoning-policy.js";
import { resolveSystemLookupHostId } from "./host-lookup.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import {
  requestProviderHealth,
  type ProviderHealthResult,
} from "./provider-health-requests.js";
import { mapProviderMaintenanceRequests } from "./provider-maintenance-concurrency.js";

type SystemExecutionOptionsRequest = SystemExecutionOptionsQuery;

interface BuildModelLoadErrorArgs {
  error: ApiError;
  provider: ProviderInfo;
}

interface ResolveSystemProviderModelsArgs {
  cwd?: string;
  hostId: string;
  providerId: string;
}

type ModelListResult = Pick<
  SystemExecutionOptionsResponse,
  "modelLoadError" | "models" | "selectedOnlyModels"
>;

function unavailableProviderModelResult(providerId: string): ModelListResult {
  return {
    models: [],
    selectedOnlyModels: [],
    modelLoadError: { providerId, code: "provider_unavailable", detail: null },
  };
}

interface AppendCustomModelsArgs {
  customModels: CustomProviderModel[];
  models: AvailableModel[];
  providerId: string;
  selectedOnlyModels: AvailableModel[];
}

type AppendCustomModelsResult = Pick<
  SystemExecutionOptionsResponse,
  "models" | "selectedOnlyModels"
>;

type ProviderCapabilityFilter =
  | NonNullable<SystemProvidersQuery["capability"]>
  | "installation";
type ListSystemProviderInfosRequest = Omit<
  SystemProvidersQuery,
  "capability"
> & {
  capability?: ProviderCapabilityFilter;
  onlyProviderId?: string;
  projectId?: string;
};

interface ProviderFilter {
  capability?: ProviderCapabilityFilter;
  providerId?: string;
}

interface ResolveSystemProviderInfosPlanResult {
  hostId: string | null;
  offlineHostId: string | null;
  hostLookupError: ApiError | null;
  providersPromise: Promise<ProviderInfo[]>;
}

function providerMatchesFilter(
  provider: ProviderInfo,
  { capability, providerId }: ProviderFilter,
): boolean {
  if (providerId !== undefined && provider.id !== providerId) return false;
  switch (capability) {
    case "installation":
      return provider.maintenance.installation;
    case "usage":
      return provider.maintenance.usage;
    case undefined:
      return true;
  }
}

export function listConfiguredSystemProviderInfos(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  filter: ProviderFilter = {},
): ProviderInfo[] {
  const disabled = deps.providerRegistry.disabledProviderIds();
  return deps.providerRegistry
    .list()
    .filter(
      (entry) =>
        !disabled.has(entry.info.id) &&
        entry.visibility === "always" &&
        providerMatchesFilter(entry.info, filter),
    )
    .map((entry) => entry.info);
}

function includeRequestedRegisteredProvider(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  providers: ProviderInfo[],
  providerId: string | undefined,
): ProviderInfo[] {
  if (
    providerId === undefined ||
    providers.some((provider) => provider.id === providerId)
  ) {
    return providers;
  }
  const registration = deps.providerRegistry.get(providerId);
  return registration === null ||
    deps.providerRegistry.disabledProviderIds().has(providerId)
    ? providers
    : [...providers, registration.info];
}

function canOmitProviderDiscoveryForError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError && (error.status === 502 || error.status === 504)
  );
}

export function listInstalledOnlyProviderRegistrations(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  filter: ProviderFilter = {},
): ProviderRegistration[] {
  const disabled = deps.providerRegistry.disabledProviderIds();
  return deps.providerRegistry
    .list()
    .filter(
      (registration) =>
        !disabled.has(registration.info.id) &&
        registration.visibility === "installed" &&
        providerMatchesFilter(registration.info, filter),
    );
}

export function isInstalledProviderHealth(
  result: ProviderHealthResult,
): boolean {
  return result.supported && result.health.status !== "not_installed";
}

export function probeInstalledProvider(
  deps: LoggedWorkSessionDeps,
  args: {
    hostId: string;
    providerId: string;
    bridgeLaunch: HostDaemonBridgeLaunch;
    budget: ProviderListingBudget;
  },
): Promise<boolean> {
  return requestProviderHealth(deps, {
    hostId: args.hostId,
    providerId: args.providerId,
    bridgeLaunch: args.bridgeLaunch,
    timeoutMs: args.budget.remainingMs(),
  }).then(isInstalledProviderHealth);
}

export function omitInstalledProviderAfterError(
  deps: LoggedWorkSessionDeps,
  key: ProviderHealthCacheKey,
  error: unknown,
): void {
  deps.providerRegistry.forgetInstalledKey(key);
  if (!canOmitProviderDiscoveryForError(error)) {
    throw error;
  }
  if (!isSuspendedHostUnavailableError(error)) {
    deps.logger.warn(
      {
        ...expectedFallbackErrorLogFields(error),
        hostId: key.hostId,
        providerId: key.providerId,
      },
      "Failed to resolve installed-only provider status",
    );
  }
}

async function listInstalledPluginProviderInfos(
  deps: LoggedWorkSessionDeps,
  hostId: string,
  filter: ProviderFilter,
): Promise<ProviderInfo[]> {
  const registrations = listInstalledOnlyProviderRegistrations(deps, filter);
  const budget = createProviderListingBudget();
  const results = await mapProviderMaintenanceRequests(
    registrations,
    async (registration) => {
      const bridgeLaunch = resolveBridgeLaunchForProviderId(
        deps,
        registration.info.id,
      );
      if (bridgeLaunch === null) return null;
      const cacheKey: ProviderHealthCacheKey = {
        hostId,
        providerId: registration.info.id,
      };
      const probe = (probeBudget: ProviderListingBudget) =>
        probeInstalledProvider(deps, {
          hostId,
          providerId: registration.info.id,
          bridgeLaunch,
          budget: probeBudget,
        });
      const cached = deps.providerRegistry.lookupInstalled(cacheKey);
      try {
        const installed = cached ?? probe(budget);
        if (cached === undefined) {
          deps.providerRegistry.rememberInstalled(cacheKey, installed);
        } else {
          void deps.providerRegistry.revalidateInstalled(cacheKey, () =>
            probe(createProviderListingBudget()),
          );
        }
        return (await installed) ? registration.info : null;
      } catch (error) {
        omitInstalledProviderAfterError(deps, cacheKey, error);
        return null;
      }
    },
  );
  return results.filter(
    (provider): provider is ProviderInfo => provider !== null,
  );
}

export async function listSystemProviderInfosForHost(
  deps: LoggedWorkSessionDeps,
  hostId: string,
  filter: ProviderFilter = {},
): Promise<ProviderInfo[]> {
  const configured = listConfiguredSystemProviderInfos(deps, filter);
  const installed = await listInstalledPluginProviderInfos(
    deps,
    hostId,
    filter,
  );
  const visibleIds = new Set([
    ...configured.map((provider) => provider.id),
    ...installed.map((provider) => provider.id),
  ]);
  return deps.providerRegistry
    .list()
    .filter((registration) => visibleIds.has(registration.info.id))
    .map((registration) => registration.info);
}

function resolveSystemProviderInfosPlan(
  deps: LoggedWorkSessionDeps,
  query: ListSystemProviderInfosRequest = {},
): ResolveSystemProviderInfosPlanResult {
  let resolvedHostId: string | null = null;
  try {
    const hostId = resolveSystemLookupHostId(deps, query);
    resolvedHostId = hostId;
    requireConnectedHostSession(deps, hostId);
    return {
      hostId,
      offlineHostId: null,
      hostLookupError: null,
      providersPromise: listSystemProviderInfosForHost(deps, hostId, {
        capability: query.capability,
        providerId: query.onlyProviderId,
      }),
    };
  } catch (error) {
    if (!canOmitProviderDiscoveryForError(error)) {
      throw error;
    }
    if (!isSuspendedHostUnavailableError(error)) {
      deps.logger.warn(
        expectedFallbackErrorLogFields(error),
        "Failed to resolve host for provider discovery",
      );
    }
    return {
      hostId: null,
      offlineHostId: resolvedHostId,
      hostLookupError: error,
      providersPromise: Promise.resolve(
        listConfiguredSystemProviderInfos(deps, {
          capability: query.capability,
          providerId: query.onlyProviderId,
        }),
      ),
    };
  }
}

export async function listSystemProviderInfos(
  deps: LoggedWorkSessionDeps,
  query: ListSystemProviderInfosRequest = {},
): Promise<ProviderInfo[]> {
  await deps.providerRegistry.whenRegistrationsSettled();
  return await resolveSystemProviderInfosPlan(deps, query).providersPromise;
}

export async function resolveSystemProviderModels(
  deps: LoggedWorkSessionDeps,
  args: ResolveSystemProviderModelsArgs,
): Promise<ModelListResult> {
  await deps.providerRegistry.whenProviderRegistered(args.providerId);
  const provider = includeRequestedRegisteredProvider(
    deps,
    listConfiguredSystemProviderInfos(deps),
    args.providerId,
  ).find((entry) => entry.id === args.providerId);
  if (provider === undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      `Unsupported provider ${args.providerId}`,
    );
  }

  const result = await loadSystemProviderModels(deps, {
    cwd: args.cwd ?? null,
    hostId: args.hostId,
    provider,
    access: { kind: "validation", requiredModel: null },
  });
  const { models, selectedOnlyModels } = appendCustomModels(
    deps.providerRegistry,
    {
      customModels: deps.config.customModels,
      models: result.models,
      providerId: provider.id,
      selectedOnlyModels: result.selectedOnlyModels,
    },
  );
  return {
    models,
    selectedOnlyModels,
    modelLoadError: result.modelLoadError,
  };
}

function listVisibleCustomModels(
  deps: Pick<LoggedWorkSessionDeps, "config" | "db">,
): CustomProviderModel[] {
  if (deps.config.customModels.length === 0) {
    return deps.config.customModels;
  }
  return getAppSettings(deps.db).streamerMode ? [] : deps.config.customModels;
}

function buildCustomModel(
  registry: ProviderRegistryService,
  customModel: CustomProviderModel,
): AvailableModel {
  const routeProviderId = customModel.model.split("/")[0];
  return {
    id: customModel.model,
    model: customModel.model,
    displayName: customModel.displayName ?? customModel.model,
    ...(routeProviderId ? { routeProviderId } : {}),
    description: "Custom model from config.json",
    reasoningDiscovery: "known",
    supportedReasoningEfforts: reasoningEffortsForLevels(
      getSupportedReasoningLevelsForProvider(registry, customModel.providerId),
    ),
    defaultReasoningEffort: "medium",
    isDefault: false,
  };
}

function prioritizeLatestCodexModels(
  models: AvailableModel[],
  selectedOnlyModels: AvailableModel[],
): AppendCustomModelsResult {
  const versions = new Intl.Collator("en", { numeric: true });
  const families = models.flatMap((model) => {
    const match = /^(.*\/)?gpt-(\d+(?:\.\d+)*)-(astra|sol|terra|luna)$/u.exec(
      model.model,
    );
    return match === null
      ? []
      : [
          {
            model,
            family: `${model.routeProviderId ?? ""}:${match[1] ?? ""}${match[3]}`,
            version: match[2],
          },
        ];
  });
  const latest = new Map<string, (typeof families)[number]>();
  for (const entry of families) {
    const current = latest.get(entry.family);
    if (
      current === undefined ||
      versions.compare(entry.version, current.version) > 0
    ) {
      latest.set(entry.family, entry);
    }
  }
  const superseded = new Set<string>();
  const replacementDefaults = new Set<string>();
  for (const entry of families) {
    const replacement = latest.get(entry.family);
    if (
      replacement === undefined ||
      replacement.model.model === entry.model.model
    )
      continue;
    superseded.add(entry.model.model);
    if (entry.model.isDefault) replacementDefaults.add(replacement.model.model);
  }
  return {
    models: models
      .filter((model) => !superseded.has(model.model))
      .map((model) =>
        replacementDefaults.has(model.model)
          ? { ...model, isDefault: true }
          : model,
      ),
    selectedOnlyModels: [
      ...models.filter((model) => superseded.has(model.model)),
      ...selectedOnlyModels,
    ],
  };
}

// A configured custom-model list is an allowlist for that provider. Catalog
// metadata still wins on model-id collision, while the configured display
// label and inferred route provider keep the curated picker stable. This also
// runs when provider discovery fails so configured models stay selectable.
export function appendCustomModels(
  registry: ProviderRegistryService,
  {
    customModels,
    models,
    providerId,
    selectedOnlyModels,
  }: AppendCustomModelsArgs,
): AppendCustomModelsResult {
  const providerCustomModels = customModels.filter(
    (customModel) => customModel.providerId === providerId,
  );
  if (providerCustomModels.length === 0) {
    return providerId === "codex"
      ? prioritizeLatestCodexModels(models, selectedOnlyModels)
      : { models, selectedOnlyModels };
  }

  const seenModelIds = new Set(models.map((model) => model.model));
  const appendedModels: AvailableModel[] = [];

  for (const customModel of providerCustomModels) {
    if (seenModelIds.has(customModel.model)) {
      continue;
    }
    seenModelIds.add(customModel.model);
    const selectedOnlyMatch = selectedOnlyModels.find(
      (model) => model.model === customModel.model,
    );
    if (selectedOnlyMatch !== undefined) {
      appendedModels.push(selectedOnlyMatch);
      continue;
    }
    appendedModels.push(buildCustomModel(registry, customModel));
  }

  const allowedModelIds = new Set(
    providerCustomModels.map((customModel) => customModel.model),
  );
  const customModelById = new Map<string, CustomProviderModel>();
  for (const customModel of providerCustomModels) {
    if (!customModelById.has(customModel.model)) {
      customModelById.set(customModel.model, customModel);
    }
  }

  return {
    models: [...models, ...appendedModels]
      .filter((model) => allowedModelIds.has(model.model))
      .map((model) => {
        const configured = customModelById.get(model.model);
        const routeProviderId = model.model.split("/")[0];
        return {
          ...model,
          ...(configured?.displayName !== undefined
            ? { displayName: configured.displayName }
            : {}),
          ...(configured?.submenu !== undefined
            ? { submenu: configured.submenu }
            : {}),
          ...(model.routeProviderId || !routeProviderId
            ? {}
            : { routeProviderId }),
        };
      }),
    selectedOnlyModels: [],
  };
}

export function resolveSystemExecutionOptions(
  deps: LoggedWorkSessionDeps,
  query: SystemExecutionOptionsRequest,
): Promise<SystemExecutionOptionsResponse> {
  return resolveExecutionOptions(
    deps,
    query,
    query.preferCached === "true"
      ? {
          kind: "picker",
          passive: query.passive === "true",
          selectedModel: query.selectedModel,
        }
      : {
          kind: "validation",
          requiredModel: query.selectedModel ?? null,
          selectedModel: query.selectedModel,
        },
  );
}

export function resolveSystemExecutionOptionsForValidation(
  deps: LoggedWorkSessionDeps,
  query: SystemExecutionOptionsRequest,
  requiredModel: string | null,
): Promise<SystemExecutionOptionsResponse> {
  return resolveExecutionOptions(deps, query, {
    kind: "validation",
    requiredModel,
  });
}

async function resolveExecutionOptions(
  deps: LoggedWorkSessionDeps,
  query: SystemExecutionOptionsRequest,
  access: ProviderModelCatalogAccess,
): Promise<SystemExecutionOptionsResponse> {
  if (query.providerId === undefined) {
    await deps.providerRegistry.whenRegistrationsSettled();
  } else {
    await deps.providerRegistry.whenProviderRegistered(query.providerId);
  }
  if (query.projectId !== undefined) {
    requireProject(deps.db, query.projectId);
  }
  const { hostId, offlineHostId, hostLookupError, providersPromise } =
    resolveSystemProviderInfosPlan(deps, query);
  const catalogHostId = hostId ?? offlineHostId;
  const cwd =
    query.environmentId !== undefined
      ? (requireEnvironment(deps.db, query.environmentId).path ?? undefined)
      : query.projectId !== undefined && catalogHostId !== null
        ? projectCheckoutPathOnHost(deps, query.projectId, catalogHostId)
        : undefined;
  const configuredRequestedProvider = query.providerId
    ? includeRequestedRegisteredProvider(
        deps,
        listConfiguredSystemProviderInfos(deps),
        query.providerId,
      ).find((provider) => provider.id === query.providerId)
    : undefined;
  const earlyModelResultPromise =
    hostId !== null && configuredRequestedProvider
      ? loadSystemProviderModels(deps, {
          cwd: cwd ?? null,
          hostId,
          provider: configuredRequestedProvider,
          access,
        })
      : null;
  let providers: ProviderInfo[];
  try {
    providers = await providersPromise;
  } catch (error) {
    await earlyModelResultPromise?.catch(() => undefined);
    throw error;
  }
  providers = includeRequestedRegisteredProvider(
    deps,
    providers,
    query.providerId,
  );
  const requestedProvider = query.providerId
    ? providers.find((provider) => provider.id === query.providerId)
    : undefined;
  const modelsProvider =
    earlyModelResultPromise !== null
      ? configuredRequestedProvider
      : query.providerId === undefined
        ? providers[0]
        : requestedProvider;

  const permissionCeiling = getHostPermissionCeiling(deps, hostId);

  if (!modelsProvider) {
    return {
      providers,
      permissionCeiling,
      models: [],
      selectedOnlyModels: [],
      modelLoadError: null,
    };
  }

  if (!modelsProvider.available) {
    return {
      providers,
      permissionCeiling,
      ...unavailableProviderModelResult(modelsProvider.id),
    };
  }

  if (hostId === null) {
    const serverPlaced = await loadServerPlacedProviderModels(
      deps,
      modelsProvider.id,
    );
    const lastKnown =
      serverPlaced === null && offlineHostId !== null
        ? deps.lifecycleDedupers.providerModelCatalogs.getLastKnownCatalog(
            deps,
            {
              hostId: offlineHostId,
              providerId: modelsProvider.id,
              cwd: cwd ?? null,
            },
          )
        : null;
    const listed = serverPlaced ?? lastKnown;
    const { models, selectedOnlyModels } = appendCustomModels(
      deps.providerRegistry,
      {
        customModels: listVisibleCustomModels(deps),
        models: listed?.models ?? [],
        providerId: modelsProvider.id,
        selectedOnlyModels: listed?.selectedOnlyModels ?? [],
      },
    );
    return {
      providers,
      permissionCeiling,
      models,
      selectedOnlyModels,
      modelLoadError:
        serverPlaced !== null
          ? serverPlaced.modelLoadError
          : lastKnown !== null || hostLookupError === null
            ? null
            : buildModelLoadError({
                error: hostLookupError,
                provider: modelsProvider,
              }),
    };
  }

  const modelResult =
    earlyModelResultPromise !== null
      ? await earlyModelResultPromise
      : await loadSystemProviderModels(deps, {
          cwd: cwd ?? null,
          hostId,
          provider: modelsProvider,
          access,
        });

  const { models, selectedOnlyModels } = appendCustomModels(
    deps.providerRegistry,
    {
      customModels: listVisibleCustomModels(deps),
      models: modelResult.models,
      providerId: modelsProvider.id,
      selectedOnlyModels: modelResult.selectedOnlyModels,
    },
  );

  return {
    providers,
    permissionCeiling,
    models,
    selectedOnlyModels,
    modelLoadError: modelResult.modelLoadError,
  };
}

export async function loadServerPlacedProviderModels(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  providerId: string,
): Promise<ModelListResult | null> {
  const registration = deps.providerRegistry.get(providerId);
  if (registration?.placement !== "server") {
    return null;
  }
  try {
    const listed = (await registration.serverBridge?.listModels()) ?? null;
    return {
      models:
        listed?.models ??
        registration.fallbackModels.map((model) => ({
          ...model,
          supportedReasoningEfforts: model.supportedReasoningEfforts.map(
            (effort) => ({ ...effort }),
          ),
        })),
      selectedOnlyModels: listed?.selectedOnlyModels ?? [],
      modelLoadError: null,
    };
  } catch (error) {
    return {
      models: [],
      selectedOnlyModels: [],
      modelLoadError: {
        providerId,
        code: "failed",
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

async function loadSystemProviderModels(
  deps: LoggedWorkSessionDeps,
  args: {
    cwd: string | null;
    hostId: string | null;
    provider: ProviderInfo;
    access: ProviderModelCatalogAccess;
  },
): Promise<ModelListResult> {
  if (!args.provider.available) {
    return unavailableProviderModelResult(args.provider.id);
  }
  const serverPlaced = await loadServerPlacedProviderModels(
    deps,
    args.provider.id,
  );
  if (serverPlaced !== null) {
    return serverPlaced;
  }
  if (args.hostId === null) {
    return { models: [], selectedOnlyModels: [], modelLoadError: null };
  }
  const hostArgs = { ...args, hostId: args.hostId };
  const result = await deps.lifecycleDedupers.providerModelCatalogs.read(
    deps,
    hostArgs,
  );
  if (result.kind === "catalog") {
    return {
      models: result.models,
      selectedOnlyModels: result.selectedOnlyModels,
      modelLoadError: null,
    };
  }
  return {
    models: listFallbackModelsForLoadError(deps, {
      code: result.code,
      providerId: args.provider.id,
    }),
    selectedOnlyModels: [],
    modelLoadError: {
      providerId: args.provider.id,
      code: result.code,
      detail: result.detail,
    },
  };
}

function listFallbackModelsForLoadError(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  {
    code,
    providerId,
  }: {
    code: SystemExecutionOptionsModelLoadErrorCode;
    providerId: string;
  },
): AvailableModel[] {
  if (code !== "timeout" && code !== "failed") {
    return [];
  }
  const fallback = deps.providerRegistry.get(providerId)?.fallbackModels ?? [];
  return fallback.map((model) => ({
    ...model,
    supportedReasoningEfforts: model.supportedReasoningEfforts.map(
      (effort) => ({ ...effort }),
    ),
  }));
}

function buildModelLoadError({
  error,
  provider,
}: BuildModelLoadErrorArgs): SystemExecutionOptionsModelLoadError {
  return {
    providerId: provider.id,
    code: toProviderModelCatalogFailureCode(error),
    detail: toProviderModelCatalogFailureDetail(error),
  };
}
