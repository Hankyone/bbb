import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  PrivateBuildInstall,
  PrivateBuildInstallPhase,
} from "@bb/server-contract";
import { toast } from "sonner";
import { Button } from "@bb/shared-ui/button";
import type { IconName } from "@bb/shared-ui/icon";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { cn } from "@bb/shared-ui/lib/utils";
import { usePrivateBuildStatus } from "@/hooks/queries/system-queries";
import { sdk } from "@/lib/sdk";
import {
  claimPrivateBuildInstallFailure,
  clearTrackedPrivateBuildInstall,
  getTrackedPrivateBuildInstall,
  subscribeTrackedPrivateBuildInstall,
  trackPrivateBuildInstall,
} from "./private-build-install-session";
import { ServerStatusNotice } from "../server-status/ServerStatusNotice";

const POLL_INTERVAL_MS = 500;
const ANSWER_TIMEOUT_MS = 3_000;
const SLOW_RESTART_SECONDS = 25;
const PATIENCE_MS = 6 * 60 * 1000;
const FAILED_TITLE = "The update didn't install";
const FAILED_MESSAGE = "The installer stopped with an error.";

type StepId = "stop" | "restart" | "plugins" | "finish";
type StepStatus = "pending" | "running" | "done";

const STEPS: readonly { id: StepId; label: string }[] = [
  { id: "stop", label: "Stop the server" },
  { id: "restart", label: "Restart with the update" },
  { id: "plugins", label: "Start plugins" },
  { id: "finish", label: "Finish setting up" },
];

const STEP_PRESENTATION: Record<
  StepStatus,
  { icon: IconName; iconClassName: string; label: string }
> = {
  pending: {
    icon: "Circle",
    iconClassName: "text-subtle-foreground/60",
    label: "Waiting",
  },
  running: {
    icon: "Spinner",
    iconClassName: "text-foreground",
    label: "In progress",
  },
  done: {
    icon: "CircleCheck",
    iconClassName: "text-foreground",
    label: "Done",
  },
};

function isActivePhase(phase: PrivateBuildInstallPhase): boolean {
  return phase !== "done" && phase !== "failed";
}

function runningStep(
  phase: PrivateBuildInstallPhase | null,
  reachable: boolean,
): StepId | null {
  if (phase === "done") return null;
  if (phase === "plugins") return "plugins";
  if (phase === "finishing") return "finish";
  if (phase === "restarting" || !reachable) return "restart";
  return "stop";
}

function stepStatuses(running: StepId | null): Record<StepId, StepStatus> {
  const runningIndex =
    running === null
      ? STEPS.length
      : STEPS.findIndex((step) => step.id === running);
  return Object.fromEntries(
    STEPS.map((step, index) => [
      step.id,
      index < runningIndex
        ? "done"
        : index === runningIndex
          ? "running"
          : "pending",
    ]),
  ) as Record<StepId, StepStatus>;
}

interface InstallReading {
  installId: string;
  lastAnswerAt: number;
  reachable: boolean;
  install: PrivateBuildInstall | null;
  checkedAt: number;
}

async function readInstall(
  installId: string,
  signal: AbortSignal,
): Promise<InstallReading | null> {
  try {
    const status = await sdk.system.privateBuild({
      signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]),
    });
    return {
      installId,
      lastAnswerAt: Date.now(),
      reachable: true,
      install: status.install?.id === installId ? status.install : null,
      checkedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

function useInstallReading(
  installId: string | null,
  intervalMs: number,
): InstallReading | null {
  const [reading, setReading] = useState<InstallReading | null>(null);
  useEffect(() => {
    if (installId === null) return;
    const controller = new AbortController();
    const pending: { timer?: ReturnType<typeof setTimeout> } = {};
    const followedAt = Date.now();
    const poll = async (): Promise<void> => {
      const next = await readInstall(installId, controller.signal);
      if (controller.signal.aborted) return;
      setReading(
        (previous) =>
          next ?? {
            installId,
            lastAnswerAt: previous?.lastAnswerAt ?? followedAt,
            reachable: false,
            install:
              previous?.installId === installId ? previous.install : null,
            checkedAt: Date.now(),
          },
      );
      pending.timer = setTimeout(() => {
        void poll();
      }, intervalMs);
    };
    void poll();
    return () => {
      controller.abort();
      if (pending.timer !== undefined) clearTimeout(pending.timer);
    };
  }, [installId, intervalMs]);
  return reading !== null && reading.installId === installId ? reading : null;
}

function reloadWindow(): void {
  window.location.reload();
}

export interface PrivateBuildInstallOverlayProps {
  reloadPage?: () => void;
  pollIntervalMs?: number;
  patienceMs?: number;
}

export function PrivateBuildInstallOverlay({
  reloadPage = reloadWindow,
  pollIntervalMs = POLL_INTERVAL_MS,
  patienceMs = PATIENCE_MS,
}: PrivateBuildInstallOverlayProps) {
  const tracked = useSyncExternalStore(
    subscribeTrackedPrivateBuildInstall,
    getTrackedPrivateBuildInstall,
  );
  const observed = usePrivateBuildStatus().data?.install ?? null;
  const reading = useInstallReading(tracked?.id ?? null, pollIntervalMs);
  const reloading = useRef(false);
  const [reloadStarted, setReloadStarted] = useState(false);

  useEffect(() => {
    if (
      reloading.current ||
      tracked !== null ||
      observed === null ||
      !isActivePhase(observed.phase)
    )
      return;
    trackPrivateBuildInstall({
      id: observed.id,
      version: observed.version,
      startedAt: Date.now(),
    });
  }, [observed, tracked]);

  const install = reading?.install ?? null;
  const finished = install?.phase === "done";
  const failed = install?.phase === "failed";
  const failure = failed ? install : observed;

  useEffect(() => {
    if (failure?.phase !== "failed" || (tracked !== null && !failed)) return;
    if (!claimPrivateBuildInstallFailure(failure.id) || failed) return;
    toast.error(FAILED_TITLE, {
      description: failure.message ?? FAILED_MESSAGE,
      duration: Infinity,
    });
  }, [failed, failure, tracked]);

  const reloadNow = useCallback(() => {
    if (reloading.current) return;
    reloading.current = true;
    setReloadStarted(true);
    clearTrackedPrivateBuildInstall();
    reloadPage();
  }, [reloadPage]);

  useEffect(() => {
    if (finished) reloadNow();
  }, [finished, reloadNow]);

  if (tracked === null && !reloadStarted) return null;

  const version = install?.version ?? tracked?.version ?? null;
  const overdue =
    !failed &&
    !finished &&
    tracked !== null &&
    reading !== null &&
    reading.checkedAt - tracked.startedAt > patienceMs;

  return (
    <PrivateBuildInstallOverlayView
      version={version}
      phase={install?.phase ?? null}
      reachable={reading?.reachable ?? true}
      silentSeconds={
        reading === null
          ? 0
          : Math.round((reading.checkedAt - reading.lastAnswerAt) / 1000)
      }
      failureMessage={failed ? install.message : null}
      overdue={overdue}
      reloading={reloadStarted || finished}
      onReload={reloadNow}
    />
  );
}

export interface PrivateBuildInstallOverlayViewProps {
  version: string | null;
  phase: PrivateBuildInstallPhase | null;
  reachable: boolean;
  silentSeconds: number;
  failureMessage: string | null;
  overdue: boolean;
  reloading: boolean;
  onReload: () => void;
}

export function PrivateBuildInstallOverlayView(
  props: PrivateBuildInstallOverlayViewProps,
) {
  const { phase, reachable, overdue, reloading } = props;
  const stillWorking =
    reachable &&
    !overdue &&
    !reloading &&
    (phase === null || phase === "starting");
  return stillWorking ? (
    <ServerStatusNotice>
      Preparing the update. bb restarts in a few seconds.
    </ServerStatusNotice>
  ) : (
    <UpdateScreen {...props} />
  );
}

function progressMessage({
  overdue,
  reachable,
  reloading,
  silentSeconds,
}: PrivateBuildInstallOverlayViewProps): string {
  if (reloading) return "Everything is ready. Reloading bb…";
  if (overdue) {
    return "This is taking longer than usual. You can keep waiting or reload bb.";
  }
  if (reachable) return "The server is running. bb reloads when it is ready.";
  if (silentSeconds < SLOW_RESTART_SECONDS) {
    return `The server is restarting (${silentSeconds}s). This usually takes about 10 seconds.`;
  }
  return `The server has not answered for ${silentSeconds}s. bb keeps starting it, and goes back to the previous version if the new one does not run.`;
}

function UpdateScreen(props: PrivateBuildInstallOverlayViewProps) {
  const {
    version,
    phase,
    reachable,
    failureMessage,
    overdue,
    reloading,
    onReload,
  } = props;
  const titleId = useId();
  const descriptionId = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const failed = phase === "failed";
  const statuses = stepStatuses(
    reloading ? null : runningStep(phase, reachable),
  );

  useEffect(() => {
    layerRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      ref={layerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      tabIndex={-1}
      data-private-build-install-overlay
      className="fixed inset-0 z-60 flex items-center justify-center overflow-y-auto bg-surface-scrim p-4 outline-none"
    >
      <div className="grid w-full max-w-md grid-cols-[minmax(0,1fr)] gap-4 rounded-lg border border-border bg-background p-6 shadow-lg">
        <div className="space-y-1.5">
          <h2
            id={titleId}
            className="text-base leading-tight font-semibold tracking-tight text-foreground"
          >
            {failed
              ? FAILED_TITLE
              : version === null
                ? "Updating bb"
                : `Updating bb to ${version}`}
          </h2>
          <p
            id={descriptionId}
            aria-live="polite"
            className={cn(
              "text-sm break-words",
              failed ? "text-destructive-text" : "text-muted-foreground",
            )}
          >
            {failed
              ? (failureMessage ?? FAILED_MESSAGE)
              : progressMessage(props)}
          </p>
        </div>
        {failed ? null : (
          <ol className="space-y-2" aria-label="Update steps">
            {STEPS.map((step) => {
              const status = statuses[step.id];
              const presentation = STEP_PRESENTATION[status];
              return (
                <li
                  key={step.id}
                  data-step={step.id}
                  data-status={status}
                  className="flex items-start gap-2.5"
                >
                  <ActivityMotion
                    motion="spin"
                    active={status === "running"}
                    icon={presentation.icon}
                    aria-hidden
                    iconClassName={cn(
                      "mt-0.5 size-4 shrink-0",
                      presentation.iconClassName,
                    )}
                  />
                  <p
                    className={cn(
                      "text-sm",
                      status === "pending"
                        ? "text-muted-foreground"
                        : "text-foreground",
                    )}
                  >
                    <span>{step.label}</span>
                    <span className="sr-only">{`, ${presentation.label}`}</span>
                  </p>
                </li>
              );
            })}
          </ol>
        )}
        {failed || overdue ? (
          <div className="flex justify-end">
            <Button type="button" onClick={onReload}>
              Reload bb
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
