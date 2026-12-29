import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { nanoid } from "nanoid";
import { toast } from "sonner";
import type { ProviderCliKey } from "@bb/host-daemon-contract";
import type {
  PrivateBuildStatusResponse,
  PrivateDesktopBuild,
} from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import { Icon, type BuiltinIconName } from "@bb/shared-ui/icon";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import { cn } from "@bb/shared-ui/lib/utils";
import { useProviderCliInstallRunner } from "@/components/provider-cli/provider-cli-install";
import { providerCliJobKey } from "@/components/provider-cli/provider-cli-install-store";
import {
  clearTrackedPrivateBuildInstall,
  trackPrivateBuildInstall,
} from "@/components/private-build/private-build-install-session";
import { ProviderIconMark } from "@/components/plugin/ProviderIconMark";
import { SidebarMenuItem } from "@/components/ui/sidebar.js";
import {
  usePrivateBuildStatus,
  useSystemProviders,
} from "@/hooks/queries/system-queries";
import { usePrivateBuildUpdateDraft } from "@/hooks/usePrivateBuildUpdateDraft";
import {
  useUpdateInventory,
  type UpdateInventory,
} from "@/hooks/useUpdateInventory";
import { asHttpError, getHttpErrorMessage } from "@/lib/http-error";
import { getProviderIconInfo } from "@/lib/provider-icon";
import { getSettingsTargetPath } from "@/lib/settings-sections";
import { sdk } from "@/lib/sdk";

export interface SidebarUpdatesMenuProps {
  onNavigate?: () => void;
}

interface StaleProvider {
  provider: ProviderCliKey;
  displayName: string;
}

type PendingUpdate =
  | { kind: "server"; build: PrivateBuildStatusResponse; version: string }
  | { kind: "desktop"; build: PrivateDesktopBuild }
  | { kind: "release"; version: string | null; canPrepare: boolean }
  | { kind: "providers"; providers: StaleProvider[]; running: boolean }
  | { kind: "plugins"; count: number };

const CHIP_CLASS = cn(
  "flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-sidebar-border px-2",
  "text-xs font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent",
);

const DESKTOP_APPS = {
  macos: { label: "Mac", icon: "AppleLogo" },
  windows: { label: "Windows", icon: "WindowsLogo" },
} as const satisfies Record<
  PrivateDesktopBuild["platform"],
  { label: string; icon: BuiltinIconName }
>;

function joinNames(names: string[]): string {
  if (names.length <= 1) {
    return names[0] ?? "";
  }
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function formatBuiltAt(builtAt: number | null): string | null {
  if (builtAt === null) return null;
  return `Built ${new Date(builtAt).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

function staleProvidersOf(inventory: UpdateInventory): StaleProvider[] {
  const byKey = new Map<ProviderCliKey, StaleProvider>();
  for (const machine of inventory.machines) {
    for (const issue of machine.issues) {
      if (issue.status.installed && !byKey.has(issue.provider)) {
        byKey.set(issue.provider, {
          provider: issue.provider,
          displayName: issue.status.displayName,
        });
      }
    }
  }
  return [...byKey.values()];
}

function publicReleaseOf(
  inventory: UpdateInventory,
  privateBuild: PrivateBuildStatusResponse | undefined,
): PendingUpdate | null {
  const version =
    inventory.desktopInfo?.latestVersion ??
    inventory.systemVersion?.latestVersion ??
    null;
  const serverRunsPublicVersion =
    version !== null && inventory.systemVersion?.currentVersion === version;
  const pending =
    (inventory.appUpdateAvailable && !serverRunsPublicVersion) ||
    inventory.desktopUpdateReady;
  if (!pending) return null;
  return {
    kind: "release",
    version,
    canPrepare:
      privateBuild?.updateProjectId != null &&
      version !== null &&
      inventory.appUpdateAvailable,
  };
}

function updateKey(update: PendingUpdate): string {
  return update.kind === "desktop"
    ? `desktop:${update.build.hostId}`
    : update.kind;
}

function updateTitle(update: PendingUpdate): string {
  switch (update.kind) {
    case "server":
      return `bb server ${update.version}`;
    case "desktop":
      return `${DESKTOP_APPS[update.build.platform].label} app ${update.build.version}`;
    case "release":
      return update.version === null
        ? "New bb release"
        : `bb ${update.version} release`;
    case "providers":
      return `${joinNames(update.providers.map((stale) => stale.displayName))} ${update.providers.length === 1 ? "update" : "updates"}`;
    case "plugins":
      return update.count === 1
        ? "1 plugin update"
        : `${update.count} plugin updates`;
  }
}

function chipLabel(update: PendingUpdate): string | null {
  switch (update.kind) {
    case "server":
      return update.version;
    case "desktop":
      return `${DESKTOP_APPS[update.build.platform].label} app`;
    case "release":
      return update.version === null ? "bb" : `bb ${update.version}`;
    case "providers":
      return null;
    case "plugins":
      return update.count === 1 ? "1 plugin" : `${update.count} plugins`;
  }
}

function isInProgress(update: PendingUpdate): boolean {
  switch (update.kind) {
    case "server":
    case "desktop":
      return update.build.state === "building";
    case "providers":
      return update.running;
    case "release":
    case "plugins":
      return false;
  }
}

function opensUpdatesPage(update: PendingUpdate): boolean {
  switch (update.kind) {
    case "providers":
    case "plugins":
      return true;
    case "release":
      return !update.canPrepare || update.version === null;
    case "server":
    case "desktop":
      return false;
  }
}

function waitsForThreads(update: PendingUpdate): boolean {
  return (
    update.kind === "server" &&
    update.build.state === "ready" &&
    update.build.runningThreadCount > 0
  );
}

export function SidebarUpdatesMenu({ onNavigate }: SidebarUpdatesMenuProps) {
  const [open, setOpen] = useState(false);
  const [startedDesktopHosts, setStartedDesktopHosts] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const inventory = useUpdateInventory();
  const privateBuild = usePrivateBuildStatus().data;
  const { runningJobKey } = useProviderCliInstallRunner();
  const close = () => setOpen(false);
  const closeAndNavigate = () => {
    setOpen(false);
    onNavigate?.();
  };
  const updateDraft = usePrivateBuildUpdateDraft(closeAndNavigate);

  const installServer = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (installId: string) =>
      sdk.system.installPrivateBuild({ installId }),
    onMutate: (installId) => {
      trackPrivateBuildInstall({
        id: installId,
        version: privateBuild?.version ?? null,
        startedAt: Date.now(),
      });
    },
    onError: (error) => {
      const httpError = asHttpError(error);
      if (httpError === null) return;
      clearTrackedPrivateBuildInstall();
      toast.error("Could not start update", {
        description: getHttpErrorMessage(httpError) ?? error.message,
        duration: 8_000,
      });
    },
  });

  const installDesktop = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (build: PrivateDesktopBuild) =>
      sdk.system.installPrivateBuild({
        installId: nanoid(),
        hostId: build.hostId,
      }),
    onSuccess: (_result, build) => {
      setStartedDesktopHosts((hosts) => new Set(hosts).add(build.hostId));
      toast(`Updating the ${DESKTOP_APPS[build.platform].label} app`, {
        description: `bb on ${build.hostName} closes and reopens in about a minute.`,
      });
    },
    onError: (error, build) => {
      const httpError = asHttpError(error);
      toast.error(
        `Could not start the ${DESKTOP_APPS[build.platform].label} app update`,
        {
          description:
            (httpError && getHttpErrorMessage(httpError)) ?? error.message,
          duration: 8_000,
        },
      );
    },
  });

  const staleProviders = staleProvidersOf(inventory);
  const release = publicReleaseOf(inventory, privateBuild);
  const pluginUpdateCount =
    inventory.plugins?.items.filter((item) => item.kind === "update").length ??
    0;
  const updates: PendingUpdate[] = [
    ...(privateBuild !== undefined &&
    privateBuild.state !== "none" &&
    privateBuild.version !== null
      ? [
          {
            kind: "server" as const,
            build: privateBuild,
            version: privateBuild.version,
          },
        ]
      : []),
    ...(privateBuild?.desktop ?? []).map((build) => ({
      kind: "desktop" as const,
      build,
    })),
    ...(release === null ? [] : [release]),
    ...(staleProviders.length === 0
      ? []
      : [
          {
            kind: "providers" as const,
            providers: staleProviders,
            running: inventory.machines.some((machine) =>
              machine.issues.some(
                (issue) =>
                  issue.status.installed &&
                  runningJobKey ===
                    providerCliJobKey(machine.host.id, issue.provider),
              ),
            ),
          },
        ]),
    ...(pluginUpdateCount === 0
      ? []
      : [{ kind: "plugins" as const, count: pluginUpdateCount }]),
  ];

  if (updates.length === 0) {
    return null;
  }

  const single = updates.length === 1 ? updates[0] : undefined;
  const text = single === undefined ? null : chipLabel(single);
  const label =
    single === undefined
      ? `${updates.length} updates available`
      : `${updateTitle(single)} available`;
  const allInProgress = updates.every(isInProgress);
  const waiting = updates.every(waitsForThreads);
  const updatesRoutePath = getSettingsTargetPath({ section: "updates" });

  const renderAction = (update: PendingUpdate): ReactNode => {
    switch (update.kind) {
      case "server":
        return update.build.state === "building" ? null : (
          <RowButton
            label={`Install ${updateTitle(update)}`}
            muted={waitsForThreads(update)}
            pending={installServer.isPending}
            onClick={() => {
              installServer.mutate(nanoid());
              close();
            }}
          >
            Install
          </RowButton>
        );
      case "desktop": {
        if (update.build.state === "building") return null;
        const started = startedDesktopHosts.has(update.build.hostId);
        const pending =
          installDesktop.isPending &&
          installDesktop.variables?.hostId === update.build.hostId;
        return (
          <RowButton
            label={`Install ${updateTitle(update)}`}
            pending={pending}
            disabled={started || installDesktop.isPending}
            onClick={() => installDesktop.mutate(update.build)}
          >
            {started ? "Started" : "Install"}
          </RowButton>
        );
      }
      case "release":
        return update.canPrepare && update.version !== null ? (
          <RowButton
            label={`Prepare ${updateTitle(update)} update`}
            pending={updateDraft.isPending}
            onClick={() => {
              if (update.version !== null) updateDraft.mutate(update.version);
            }}
          >
            Prepare
          </RowButton>
        ) : (
          <RowLink
            label={`Open ${updateTitle(update)}`}
            to={updatesRoutePath}
            onClick={closeAndNavigate}
          >
            Open
          </RowLink>
        );
      case "providers":
      case "plugins":
        return (
          <RowLink
            label={`Open ${updateTitle(update)}`}
            to={updatesRoutePath}
            onClick={closeAndNavigate}
          >
            Open
          </RowLink>
        );
    }
  };

  const chipClassName = cn(
    CHIP_CLASS,
    waiting && "text-muted-foreground opacity-60",
  );
  const chipContent = (
    <>
      <ActivityMotion
        motion="spin"
        active={allInProgress}
        icon={allInProgress ? "Loading" : "Download"}
        iconClassName="size-3 shrink-0 text-muted-foreground"
      />
      {text === null ? (
        <span className="flex min-w-0 items-center gap-1 overflow-hidden">
          {updates.flatMap((update) =>
            update.kind === "providers"
              ? update.providers.map((stale) => (
                  <ChipMark key={`provider:${stale.provider}`}>
                    <ProviderMark
                      provider={stale.provider}
                      className="size-3"
                    />
                  </ChipMark>
                ))
              : [
                  <ChipMark key={updateKey(update)}>
                    <UpdateIcon update={update} className="size-3" />
                  </ChipMark>,
                ],
          )}
        </span>
      ) : (
        <span className="truncate">{text}</span>
      )}
    </>
  );

  if (updates.every(opensUpdatesPage)) {
    return (
      <SidebarMenuItem className="flex min-w-0 items-center">
        <Link
          to={updatesRoutePath}
          aria-label={label}
          data-testid="sidebar-updates-chip"
          className={chipClassName}
          onClick={() => onNavigate?.()}
        >
          {chipContent}
        </Link>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem className="flex min-w-0 items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            data-testid="sidebar-updates-chip"
            data-busy={waiting || undefined}
            className={chipClassName}
          >
            {chipContent}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          mobileTitle="Updates"
          aria-label="Updates"
          className="w-80 max-w-[calc(100vw-2rem)] p-0"
        >
          <div className="border-b border-border px-3 py-2 text-sm font-medium leading-5">
            {updates.length === 1 ? "1 update" : `${updates.length} updates`}
          </div>
          <ul className="max-h-[min(70vh,32rem)] divide-y divide-border overflow-y-auto">
            {updates.map((update) => (
              <UpdateRow
                key={updateKey(update)}
                update={update}
                action={renderAction(update)}
              />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </SidebarMenuItem>
  );
}

function UpdateRow({
  update,
  action,
}: {
  update: PendingUpdate;
  action: ReactNode;
}) {
  return (
    <li
      data-testid={`sidebar-update-${updateKey(update)}`}
      className="flex items-start gap-2.5 px-3 py-2.5"
    >
      <span className="flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground">
        {isInProgress(update) ? (
          <ActivityMotion
            motion="spin"
            icon="Loading"
            iconClassName="size-3.5"
          />
        ) : (
          <UpdateIcon update={update} className="size-3.5" />
        )}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-sm font-medium leading-5">
          {updateTitle(update)}
        </div>
        <UpdateDetails update={update} />
      </div>
      {action === null ? null : <div className="shrink-0">{action}</div>}
    </li>
  );
}

function ChipMark({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      data-update-mark
      className="flex size-3 shrink-0 items-center justify-center"
    >
      {children}
    </span>
  );
}

function UpdateIcon({
  update,
  className,
}: {
  update: PendingUpdate;
  className: string;
}) {
  switch (update.kind) {
    case "server":
      return <Icon name="ComputerCloud" className={className} />;
    case "desktop":
      return (
        <Icon
          name={DESKTOP_APPS[update.build.platform].icon}
          className={className}
        />
      );
    case "release":
      return <Icon name="PackageReceive" className={className} />;
    case "providers": {
      const first = update.providers[0];
      return first === undefined ? null : (
        <ProviderMark provider={first.provider} className={className} />
      );
    }
    case "plugins":
      return <Icon name="Plug02" className={className} />;
  }
}

function ProviderMark({
  provider: providerId,
  className,
}: {
  provider: ProviderCliKey;
  className: string;
}) {
  const provider = useSystemProviders().data?.find(
    (candidate) => candidate.id === providerId,
  );
  const iconInfo = getProviderIconInfo("agent", providerId, provider ?? null);
  if (iconInfo === undefined) {
    return <Icon name="Download" className={className} />;
  }
  return provider === undefined ? (
    <iconInfo.icon className={className} />
  ) : (
    <ProviderIconMark
      provider={provider}
      icon={iconInfo.icon}
      className={className}
    />
  );
}

function UpdateDetails({ update }: { update: PendingUpdate }) {
  switch (update.kind) {
    case "server": {
      const { build } = update;
      if (build.state === "building") {
        return (
          <Detail>Packaging. It can be installed when it finishes.</Detail>
        );
      }
      const running = build.runningThreadCount;
      return (
        <>
          <Detail>{formatBuiltAt(build.builtAt)}</Detail>
          <Changelog entries={build.changelog} />
          <Detail tone={running > 0 ? "warning" : "muted"}>
            {running > 0
              ? `${running} thread${running === 1 ? " is" : "s are"} running. Installing restarts bb and stops ${running === 1 ? "it" : "them"}.`
              : "Installing restarts bb. Nothing is running."}
          </Detail>
        </>
      );
    }
    case "desktop": {
      const { build } = update;
      if (build.state === "building") {
        return <Detail>Building on {build.hostName}.</Detail>;
      }
      return (
        <>
          <Detail>
            {[build.hostName, formatBuiltAt(build.builtAt)]
              .filter((part) => part !== null)
              .join(" · ")}
          </Detail>
          <Changelog entries={build.changelog} />
          <Detail>
            The app closes and reopens. Threads keep running on the server.
          </Detail>
        </>
      );
    }
    case "release":
      return (
        <Detail>
          {update.canPrepare
            ? "Prepares an upgrade prompt in your private build project. Nothing installs or restarts."
            : "Review and install it in Settings."}
        </Detail>
      );
    case "providers":
      return (
        <Detail>
          {update.running
            ? "Updating now."
            : "New agent CLI versions are available. Update them in Settings."}
        </Detail>
      );
    case "plugins":
      return <Detail>Review and update them in Settings.</Detail>;
  }
}

function Detail({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: "muted" | "warning";
}) {
  if (children === null || children === "") return null;
  return (
    <p
      className={cn(
        "text-xs leading-4",
        tone === "warning" ? "text-warning-text" : "text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}

function Changelog({ entries }: { entries: string[] }) {
  if (entries.length === 0) return null;
  return (
    <ul className="list-disc space-y-0.5 pl-4 text-xs leading-4 text-muted-foreground">
      {entries.map((entry) => (
        <li key={entry}>{entry}</li>
      ))}
    </ul>
  );
}

function RowButton({
  children,
  label,
  muted = false,
  pending,
  disabled = false,
  onClick,
}: {
  children: ReactNode;
  label: string;
  muted?: boolean;
  pending: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={label}
      aria-busy={pending}
      data-busy={muted || undefined}
      disabled={disabled || pending}
      onClick={onClick}
      className={cn("h-7 gap-1.5 px-2.5", muted && "text-muted-foreground")}
    >
      {pending ? (
        <ActivityMotion motion="spin" icon="Loading" iconClassName="size-3" />
      ) : null}
      {children}
    </Button>
  );
}

function RowLink({
  children,
  label,
  to,
  onClick,
}: {
  children: ReactNode;
  label: string;
  to: string;
  onClick: () => void;
}) {
  return (
    <Button asChild size="sm" variant="outline" className="h-7 px-2.5">
      <Link to={to} aria-label={label} onClick={onClick}>
        {children}
      </Link>
    </Button>
  );
}
