import { hostIconSchema, type Host, type HostIcon } from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { machineIconName } from "./MachineLabel";

const HOST_ICON_LABELS: Record<HostIcon, string> = {
  apple: "Apple",
  windows: "Windows",
  linux: "Linux",
  laptop: "Laptop",
  desktop: "Desktop",
  shield: "Shield",
  cloud: "Cloud",
  terminal: "Terminal",
};

const HOST_ICON_CHOICES: readonly (HostIcon | null)[] = [
  null,
  ...hostIconSchema.options,
];

export function MachineIconPicker({
  host,
  disabled,
  onSelect,
}: {
  host: Pick<Host, "icon" | "kind" | "os">;
  disabled: boolean;
  onSelect: (icon: HostIcon | null) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Machine icon"
      className="flex flex-wrap gap-2"
    >
      {HOST_ICON_CHOICES.map((choice) => {
        const selected = choice === host.icon;
        const label = choice === null ? "Auto" : HOST_ICON_LABELS[choice];
        return (
          <button
            key={choice ?? "auto"}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={choice === null ? "Automatic" : label}
            disabled={disabled}
            onClick={() => {
              if (!selected) onSelect(choice);
            }}
            className={cn(
              "flex w-16 flex-col items-center gap-1 rounded-md border px-1 py-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected
                ? "border-foreground text-foreground"
                : "border-border text-muted-foreground hover:bg-state-hover",
              disabled && "opacity-70",
            )}
          >
            <Icon
              name={machineIconName({
                icon: choice,
                kind: host.kind,
                os: host.os,
              })}
              className="size-5"
              aria-hidden
            />
            <span className="max-w-full truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
