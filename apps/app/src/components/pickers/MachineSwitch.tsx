import type { Host } from "@bb/domain";
import { resolveMachineOsMark } from "@bb/domain/machine-icon";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import { MachineIcon } from "@/components/machines/MachineLabel";

export type MachineSwitchHosts = readonly [Host, Host];

export function machineSwitchHosts(
  hosts: readonly Host[] | null | undefined,
): MachineSwitchHosts | null {
  if (hosts?.length !== 2) return null;
  const [first, second] = [...hosts].sort(
    (left, right) =>
      left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
  );
  return first !== undefined && second !== undefined ? [first, second] : null;
}

export function machineUnavailableReason(host: Host): string | null {
  if (host.status !== "connected") return `${host.name} is offline`;
  if (host.lifecycle.phase !== "active") return `${host.name} isn't ready`;
  return null;
}

interface MachineSwitchProps {
  hosts: MachineSwitchHosts;
  selectedHostId: string | null;
  unavailableReason: (host: Host) => string | null;
  onSelect: (host: Host) => void;
  disabled?: boolean;
  className?: string;
}

export function MachineSwitch({
  hosts,
  selectedHostId,
  unavailableReason,
  onSelect,
  disabled = false,
  className,
}: MachineSwitchProps) {
  const [left, right] = hosts;
  const onRight = selectedHostId === right.id;
  const selected = onRight ? right : left;
  const other = onRight ? left : right;
  const reason = disabled ? null : unavailableReason(other);
  const blocked = disabled || reason !== null;
  const hint = reason ?? `Switch to ${other.name}`;

  return (
    <TooltipProvider delayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`Machine: ${selected.name}. ${hint}`}
            aria-disabled={blocked}
            data-machine-switch=""
            data-selected-host-id={selected.id}
            onClick={() => {
              if (!blocked) onSelect(other);
            }}
            className={cn(
              "relative mx-1 inline-flex h-6 w-[2.875rem] shrink-0 items-center justify-between rounded-full bg-muted px-1.5 text-muted-foreground outline-none transition-colors focus:outline-none focus-visible:outline-none",
              blocked
                ? "cursor-default"
                : "cursor-pointer hover:bg-accent focus-visible:bg-accent",
              disabled && "opacity-60",
              className,
            )}
          >
            <SwitchMachineIcon
              host={left}
              className={cn(
                "size-3 transition-opacity",
                onRight ? (reason ? "opacity-30" : "opacity-60") : "opacity-0",
              )}
            />
            <SwitchMachineIcon
              host={right}
              className={cn(
                "size-3 transition-opacity",
                onRight ? "opacity-0" : reason ? "opacity-30" : "opacity-60",
              )}
            />
            <span
              aria-hidden
              className={cn(
                "absolute top-0.5 left-0.5 grid size-5 place-items-center rounded-full bg-foreground text-background shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.4,1.4,0.5,1)] motion-reduce:transition-none",
                onRight && "translate-x-[1.375rem]",
              )}
            >
              <SwitchMachineIcon host={selected} className="size-3" />
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">{hint}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

const OS_LOGO_ICONS = {
  apple: "AppleLogo",
  windows: "WindowsLogo",
} as const;

function SwitchMachineIcon({
  host,
  className,
}: {
  host: Host;
  className: string;
}) {
  const mark = resolveMachineOsMark(host.os);
  if (mark === "apple" || mark === "windows") {
    return (
      <Icon
        name={OS_LOGO_ICONS[mark]}
        className={cn("shrink-0", className)}
        aria-hidden
      />
    );
  }
  return <MachineIcon host={host} className={className} />;
}
