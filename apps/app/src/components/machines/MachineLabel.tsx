import type { Host, HostIcon } from "@bb/domain";
import { Icon, type BuiltinIconName, type IconName } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { persistentHostIconName } from "@/lib/host-display";
import {
  MachineProviderIcon,
  type MachineProviderPresentation,
} from "@/components/plugin/MachineProviderIcon";

export type MachineLabelHost = Pick<
  Host,
  "icon" | "kind" | "machineProviderId" | "name" | "os" | "type"
>;

export const HOST_ICON_NAMES: Record<HostIcon, BuiltinIconName> = {
  apple: "AppleLogo",
  windows: "WindowsLogo",
  linux: "LinuxLogo",
  laptop: "Laptop",
  desktop: "Computer",
  shield: "ComputerProtection",
  cloud: "ComputerCloud",
  terminal: "ComputerTerminal01",
};

export function machineIconName(
  host: Pick<MachineLabelHost, "icon" | "kind" | "os">,
): IconName {
  if (host.icon !== null) return HOST_ICON_NAMES[host.icon];
  return persistentHostIconName(host);
}

export function resolveMachineIconProvider(
  host: MachineLabelHost,
  machineProvider: MachineProviderPresentation | null | undefined,
): MachineProviderPresentation | null {
  if (host.type !== "ephemeral" || host.machineProviderId === null) {
    return null;
  }
  if (machineProvider?.id === host.machineProviderId) {
    return machineProvider;
  }
  return {
    id: host.machineProviderId,
    displayName: host.machineProviderId,
    icon: "ComputerCloud" satisfies BuiltinIconName,
    logoUrl: null,
  };
}

export function MachineIcon({
  host,
  machineProvider,
  className,
}: {
  host: MachineLabelHost;
  machineProvider?: MachineProviderPresentation | null;
  className?: string;
}) {
  const provider = resolveMachineIconProvider(host, machineProvider);
  if (provider === null) {
    return (
      <Icon
        name={machineIconName(host)}
        className={cn("size-3.5 shrink-0", className)}
        aria-hidden
      />
    );
  }
  return (
    <MachineProviderIcon
      provider={provider}
      className={cn("size-3.5 shrink-0", className)}
    />
  );
}

export function MachineLabel({
  host,
  machineProvider,
  className,
  iconClassName,
  nameClassName,
}: {
  host: MachineLabelHost;
  machineProvider?: MachineProviderPresentation | null;
  className?: string;
  iconClassName?: string;
  nameClassName?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <MachineIcon
        host={host}
        machineProvider={machineProvider}
        className={iconClassName}
      />
      <span className={cn("min-w-0 truncate", nameClassName)}>{host.name}</span>
    </span>
  );
}
