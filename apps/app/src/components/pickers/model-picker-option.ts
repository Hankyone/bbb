import type { PickerOption } from "@bb/shared-ui/option-picker";

export const MORE_MODELS_SUBMENU_LABEL = "More models";

export interface ModelPickerOption extends PickerOption<string> {
  routeProviderId?: string;
  routeProviderLabel?: string;
  submenu?: string;
}

export function resolveModelRouteProviderId(
  model: string,
  routeProviderId?: string,
): string | undefined {
  if (routeProviderId) return routeProviderId;
  const separatorIndex = model.indexOf("/");
  return separatorIndex > 0 ? model.slice(0, separatorIndex) : undefined;
}

export function routeProviderLabel(
  option: ModelPickerOption,
): string | undefined {
  return option.routeProviderLabel ?? option.routeProviderId;
}

export function hasMultipleRoutes(
  models: readonly ModelPickerOption[],
  more: readonly ModelPickerOption[],
): boolean {
  const firstRoute = (models[0] ?? more[0])?.routeProviderId;
  const differentRoute = (option: ModelPickerOption) =>
    option.routeProviderId !== firstRoute;
  return models.some(differentRoute) || more.some(differentRoute);
}
