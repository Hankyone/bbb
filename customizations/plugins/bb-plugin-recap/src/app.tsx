import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  definePluginApp,
  experimental_ProviderModelPicker as ProviderModelPicker,
  useComposer,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalProviderModelPickerValue,
  PluginSettingsSectionProps,
} from "@get-bb/plugin-sdk/app";
import {
  DEFAULT_RECAP_PROMPT,
  generationErrorMessage,
  GENERATION_REASONS,
  isBlankRecapPrompt,
  MAX_CONCURRENT_GENERATIONS,
  MAX_RECAP_PROMPT_CHARS,
  MIN_CONCURRENT_GENERATIONS,
  normalizeRecapSettings,
  parseClampedInteger,
  recapFormIsDirty,
  settingsFormStatus,
  settingsFormStatusLabel,
} from "./recap";
import type { ModelSelection, Recap, RecapSettings, rpcContract } from "./server";

const RECAP_CHANGED = "recap-changed";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkboxFromInput(
  event: { currentTarget: EventTarget | null; target: EventTarget },
): boolean {
  const element = event.currentTarget instanceof HTMLInputElement
    ? event.currentTarget
    : event.target instanceof HTMLInputElement
      ? event.target
      : null;
  return element?.checked ?? false;
}

function textFromInput(
  event: { currentTarget: EventTarget | null; target: EventTarget },
): string {
  const element = event.currentTarget instanceof HTMLTextAreaElement || event.currentTarget instanceof HTMLInputElement
    ? event.currentTarget
    : event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement
      ? event.target
      : null;
  return element?.value ?? "";
}

function useRecapSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const [settings, setSettings] = useState<RecapSettings | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  const applySettings = useCallback((value: unknown) => {
    setSettings(normalizeRecapSettings(value));
  }, []);

  const reload = useCallback(async (background = false) => {
    if (!background) setIsLoading(true);
    try {
      applySettings(await rpcRef.current.call("recap_settings_get", {}));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (!background) setIsLoading(false);
    }
  }, [applySettings]);

  useEffect(() => {
    void reload(false);
  }, [reload]);
  const onSettingsSignal = useCallback((payload: unknown) => {
    if (isRecord(payload) && payload.settings === true) void reload(true);
  }, [reload]);
  useRealtime(RECAP_CHANGED, onSettingsSignal);

  return { settings, setSettings, isLoading, error };
}

function useThreadRecap(threadId: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [recap, setRecap] = useState<Recap | null>(null);
  const [recapThreadId, setRecapThreadId] = useState(threadId);
  const [generating, setGenerating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const threadEpoch = useRef(0);
  const epochThreadId = useRef(threadId);
  const reloadSeq = useRef(0);
  const ownedThreadId = useRef(threadId);
  if (epochThreadId.current !== threadId) {
    epochThreadId.current = threadId;
    threadEpoch.current += 1;
  }

  const applyRecap = (requestedThreadId: string, next: Recap | null) => {
    setRecap(next);
    setRecapThreadId(requestedThreadId);
    ownedThreadId.current = requestedThreadId;
  };

  const noteThreadFailure = (requestedThreadId: string) => {
    if (ownedThreadId.current !== requestedThreadId) {
      setRecap(null);
      ownedThreadId.current = requestedThreadId;
    }
    setRecapThreadId(requestedThreadId);
    setGenerating(false);
  };

  const reload = useCallback(async () => {
    const epoch = threadEpoch.current;
    const seq = ++reloadSeq.current;
    const requestedThreadId = threadId;
    setLoading(true);
    try {
      const next = await rpc.call("recap_get", { threadId: requestedThreadId });
      if (epoch !== threadEpoch.current || seq !== reloadSeq.current) return;
      applyRecap(requestedThreadId, next.recap);
      setGenerating(next.generating);
      setReadError(null);
    } catch (cause) {
      if (epoch !== threadEpoch.current || seq !== reloadSeq.current) return;
      noteThreadFailure(requestedThreadId);
      setReadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (epoch === threadEpoch.current && seq === reloadSeq.current) setLoading(false);
    }
  }, [rpc, threadId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const onSignal = useCallback((payload: unknown) => {
    if (isRecord(payload) && payload.threadId === threadId) void reload();
  }, [reload, threadId]);
  useRealtime(RECAP_CHANGED, onSignal);

  useEffect(() => { setGenerationError(null); }, [threadId]);

  const generate = useCallback(async () => {
    const epoch = threadEpoch.current;
    const requestedThreadId = threadId;
    setGenerating(true);
    setGenerationError(null);
    try {
      const next = await rpc.call("recap_generate", { threadId: requestedThreadId, automatic: false });
      if (epoch !== threadEpoch.current) return;
      if (next.recap) {
        applyRecap(requestedThreadId, next.recap);
      } else {
        noteThreadFailure(requestedThreadId);
        setGenerationError(generationErrorMessage(next.reason));
      }
    } catch (cause) {
      if (epoch !== threadEpoch.current) return;
      noteThreadFailure(requestedThreadId);
      setGenerationError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (epoch === threadEpoch.current) {
        setGenerating(false);
        void reload();
      }
    }
  }, [reload, rpc, threadId]);

  const currentThread = recapThreadId === threadId;
  return {
    recap: currentThread ? recap : null,
    generating: currentThread ? generating : false,
    loading: currentThread ? loading : true,
    error: currentThread ? (generationError ?? readError) : null,
    generate,
  };
}

const OPEN_RECAP_EVENT = "bb-recap:open";

function RecapComposerPlaceholder() {
  const { scope } = useComposer();
  if (scope.kind !== "thread") return null;
  return <ThreadRecapPlaceholder threadId={scope.threadId} />;
}

function ThreadRecapPlaceholder({ threadId }: { threadId: string }) {
  const { recap } = useThreadRecap(threadId);
  return recap ? <>{recap.summary}</> : null;
}

interface LegacyThreadHeaderActionProps {
  threadId: string;
  projectId: string;
  isCompactViewport: boolean;
}

interface LegacyThreadHeaderActionSlot {
  experimental_threadHeaderAction(registration: {
    id: string;
    title: string;
    component: ComponentType<LegacyThreadHeaderActionProps>;
  }): void;
}

function RecapGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true">
      <path
        d="M7 1.5c.4 3.2 1.3 4.1 4.5 4.5-3.2.4-4.1 1.3-4.5 4.5-.4-3.2-1.3-4.1-4.5-4.5 3.2-.4 4.1-1.3 4.5-4.5Z"
        fill="currentColor"
      />
      <path
        d="M12 10c.2 1.4.6 1.8 2 2-1.4.2-1.8.6-2 2-.2-1.4-.6-1.8-2-2 1.4-.2 1.8-.6 2-2Z"
        fill="currentColor"
        opacity="0.6"
      />
    </svg>
  );
}

function RefreshGlyph({ spinning }: { spinning: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className={spinning ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true">
      <path
        d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function recapTime(generatedAt: number): string {
  return new Date(generatedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function RecapHeaderAction({ threadId }: LegacyThreadHeaderActionProps) {
  const { recap, generating, loading, error, generate } = useThreadRecap(threadId);
  const [open, setOpen] = useState(false);
  const autoRequested = useRef(false);
  const threadBusy = error !== null && error.includes(GENERATION_REASONS.thread_not_idle);
  const errorText = error !== null && error.includes("is in status error")
    ? "Couldn't refresh: the recap model stopped with an error. Try another model in Recap settings."
    : error;

  useEffect(() => {
    const onOpenRequest = (event: Event) => {
      if (event instanceof CustomEvent && isRecord(event.detail) && event.detail.threadId === threadId) setOpen(true);
    };
    window.addEventListener(OPEN_RECAP_EVENT, onOpenRequest);
    return () => window.removeEventListener(OPEN_RECAP_EVENT, onOpenRequest);
  }, [threadId]);

  useEffect(() => {
    if (!open) {
      autoRequested.current = false;
      return;
    }
    if (autoRequested.current || loading || generating || recap || (error && !threadBusy)) return;
    autoRequested.current = true;
    void generate();
  }, [error, generate, generating, loading, open, recap, threadBusy]);

  const busy = loading || generating;
  const label = generating ? "Recap: generating" : recap ? "Recap: ready" : "Recap";

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground"
          aria-label={label}
          title={label}
        >
          <RecapGlyph
            className={generating ? "h-4 w-4 animate-pulse" : recap ? "h-4 w-4 text-success" : "h-4 w-4"}
          />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-80 max-w-[calc(100vw-1.5rem)] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-md outline-none"
        >
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-foreground">Recap</span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {generating ? "Generating…" : recap ? recapTime(recap.generatedAt) : ""}
            </span>
            <button
              type="button"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              aria-label="Refresh recap"
              title="Refresh recap"
              disabled={busy}
              onClick={() => void generate()}
            >
              <RefreshGlyph spinning={generating} />
            </button>
          </div>
          <div aria-live="polite" className="mt-1.5">
            {recap ? (
              <p className="text-sm leading-6 text-foreground">{recap.summary}</p>
            ) : busy ? (
              <p className="text-sm text-muted-foreground">Writing a recap of this thread…</p>
            ) : threadBusy ? (
              <p className="text-sm text-muted-foreground">The agent is still working. A recap shows up here once it stops.</p>
            ) : error ? null : (
              <p className="text-sm text-muted-foreground">No recap yet.</p>
            )}
            {errorText && !threadBusy ? <p role="alert" className="mt-1.5 text-xs text-destructive" title={error ?? undefined}>{errorText}</p> : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function pickerValueFromSelection(selection: ModelSelection | null): ExperimentalProviderModelPickerValue | null {
  if (
    !selection ||
    typeof selection.providerId !== "string" ||
    typeof selection.model !== "string" ||
    typeof selection.reasoningLevel !== "string"
  ) {
    return null;
  }
  return {
    providerId: selection.providerId,
    model: selection.model,
    reasoningLevel: selection.reasoningLevel,
    ...(selection.serviceTier ? { serviceTier: selection.serviceTier } : {}),
  };
}

function BoundedNumberInput({
  value,
  min,
  max,
  fallback,
  disabled,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  fallback: number;
  disabled?: boolean;
  onCommit: (next: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const display = text ?? String(value);

  const handleChange = (event: { currentTarget: EventTarget | null; target: EventTarget }) => {
    const raw = textFromInput(event);
    setText(raw);
    if (/^-?\d+$/.test(raw.trim())) {
      onCommit(parseClampedInteger(raw, fallback, min, max));
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      value={display}
      disabled={disabled}
      onChange={handleChange}
      onBlur={() => setText(null)}
      className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    />
  );
}

function SettingsSection(_props: PluginSettingsSectionProps) {
  return <SettingsSectionBody />;
}

function SettingsSectionBody() {
  const rpc = useRpc<typeof rpcContract>();
  const {
    settings,
    setSettings: setLoadedSettings,
    isLoading: settingsLoading,
    error: settingsLoadError,
  } = useRecapSettings();
  const [selection, setSelection] = useState<ModelSelection | null>(null);
  const [configured, setConfigured] = useState(false);
  const [modelLoading, setModelLoading] = useState(true);
  const [modelSaving, setModelSaving] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [localDraft, setLocalDraft] = useState<RecapSettings | null>(null);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  const loadModel = useCallback(async (background = false) => {
    if (!background) setModelLoading(true);
    try {
      const next = await rpcRef.current.call("recap_model_get", {});
      setSelection(next.selection);
      setConfigured(next.configured);
      setModelError(null);
    } catch (cause) {
      setModelError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (!background) setModelLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadModel(false);
  }, [loadModel]);
  const onModelSettingsSignal = useCallback((payload: unknown) => {
    if (isRecord(payload) && payload.settings === true) void loadModel(true);
  }, [loadModel]);
  useRealtime(RECAP_CHANGED, onModelSettingsSignal);

  const draft = settings ? (localDraft ?? settings) : null;
  const settingsDirty = localDraft !== null && settings !== null && recapFormIsDirty(localDraft, settings);

  const onModelChange = useCallback((next: ExperimentalProviderModelPickerValue) => {
    const nextSelection: ModelSelection = {
      providerId: next.providerId,
      model: next.model,
      reasoningLevel: next.reasoningLevel,
      ...(next.serviceTier ? { serviceTier: next.serviceTier } : {}),
    };
    setSelection(nextSelection);
    setModelSaving(true);
    setModelError(null);
    void rpc.call("recap_model_set", nextSelection)
      .then((result) => {
        setSelection(result.selection);
        setConfigured(true);
      })
      .catch((cause) => {
        setModelError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setModelSaving(false));
  }, [rpc]);

  const updateDraft = useCallback((update: (current: RecapSettings) => RecapSettings) => {
    if (!settings) return;
    setLocalDraft((current) => {
      const next = update(current ?? settings);
      return recapFormIsDirty(next, settings) ? next : null;
    });
    setSettingsError(null);
  }, [settings]);

  const pickerValue = pickerValueFromSelection(selection);

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        Without a choice here, recaps use a small, fast model from your default agent.
      </p>
      {modelLoading ? (
        <p className="text-xs text-muted-foreground">Loading BB models…</p>
      ) : pickerValue ? (
        <ProviderModelPicker
          value={pickerValue}
          onChange={onModelChange}
          align="start"
          className="w-full"
          disabled={modelSaving}
        />
      ) : (
        <p role="alert" className="text-sm text-destructive">BB's model catalog is unavailable.</p>
      )}
      {modelError ? <p role="alert" className="text-sm text-destructive">{modelError}</p> : null}
      {selection ? (
        <p className="text-xs text-muted-foreground">
          {configured ? "Saved selection" : "Automatic"} · {selection.providerId}/{selection.model} · {selection.reasoningLevel} reasoning
          {selection.serviceTier ? " · " + selection.serviceTier + " service tier" : ""}
        </p>
      ) : null}
      {settingsLoadError ? <p role="alert" className="text-sm text-destructive">{settingsLoadError}</p> : null}
      {settingsLoading || !draft ? (
        <p className="text-xs text-muted-foreground">Loading recap settings…</p>
      ) : (
        <>
        <form
          className="space-y-5 border-t border-border pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            const promptBlank = isBlankRecapPrompt(draft.prompt);
            if (!settingsDirty || settingsSaving || promptBlank) return;
            setSettingsSaving(true);
            setSettingsError(null);
            void rpc.call("recap_settings_set", draft)
              .then((saved) => {
                setLoadedSettings(normalizeRecapSettings(saved));
                setLocalDraft(null);
              })
              .catch((cause) => {
                setSettingsError(cause instanceof Error ? cause.message : String(cause));
              })
              .finally(() => setSettingsSaving(false));
          }}
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-medium text-foreground">Automatic recaps</p>
              <p className="text-xs text-muted-foreground">Generate a recap after the thread has been idle.</p>
            </div>
            <input
              type="checkbox"
              aria-label="Automatic recaps"
              checked={draft.auto}
              onChange={(event) => {
                const auto = checkboxFromInput(event);
                updateDraft((current) => ({ ...current, auto }));
              }}
              className="mt-0.5 h-4 w-4 accent-foreground"
            />
          </div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-medium text-foreground">Auto-clean up recaps</p>
              <p className="text-xs text-muted-foreground">Keep only the newest 1,000 visible recaps.</p>
            </div>
            <input
              type="checkbox"
              aria-label="Auto-clean up recaps"
              checked={draft.autoCleanup}
              onChange={(event) => {
                const autoCleanup = checkboxFromInput(event);
                updateDraft((current) => ({ ...current, autoCleanup }));
              }}
              className="mt-0.5 h-4 w-4 accent-foreground"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="block font-medium text-foreground">Idle delay (seconds)</span>
              <BoundedNumberInput
                value={draft.afterSeconds}
                min={0}
                max={86_400}
                fallback={0}
                disabled={settingsSaving}
                onCommit={(afterSeconds) => updateDraft((current) => ({ ...current, afterSeconds }))}
              />
              <span className="block text-xs text-muted-foreground">Wait this long after activity stops.</span>
            </label>
            <label className="space-y-1.5">
              <span className="block font-medium text-foreground">Minimum user turns</span>
              <BoundedNumberInput
                value={draft.minTurns}
                min={1}
                max={100}
                fallback={1}
                disabled={settingsSaving}
                onCommit={(minTurns) => updateDraft((current) => ({ ...current, minTurns }))}
              />
              <span className="block text-xs text-muted-foreground">Start automatically at this many user turns.</span>
            </label>
            <label className="space-y-1.5">
              <span className="block font-medium text-foreground">Max concurrent recaps</span>
              <BoundedNumberInput
                value={draft.maxConcurrent}
                min={MIN_CONCURRENT_GENERATIONS}
                max={MAX_CONCURRENT_GENERATIONS}
                fallback={MIN_CONCURRENT_GENERATIONS}
                disabled={settingsSaving}
                onCommit={(maxConcurrent) => updateDraft((current) => ({ ...current, maxConcurrent }))}
              />
              <span className="block text-xs text-muted-foreground">How many recap workers may run at once.</span>
            </label>
          </div>
          <label className="space-y-1.5">
            <span className="block font-medium text-foreground">Recap prompt</span>
            <span className="block text-xs text-muted-foreground">Instructions sent to the recap model.</span>
            <div className="relative">
              <textarea
                value={draft.prompt}
                rows={6}
                maxLength={MAX_RECAP_PROMPT_CHARS}
                spellCheck={false}
                aria-describedby="recap-prompt-count"
                onChange={(event) => {
                  const prompt = textFromInput(event);
                  updateDraft((current) => ({ ...current, prompt }));
                }}
                className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 pb-8 text-sm leading-5 text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
              <p
                id="recap-prompt-count"
                className={MAX_RECAP_PROMPT_CHARS - draft.prompt.length < 200
                  ? "pointer-events-none absolute bottom-2 right-2 rounded-md bg-background/90 px-1.5 py-0.5 text-[11px] tabular-nums text-destructive"
                  : "pointer-events-none absolute bottom-2 right-2 rounded-md bg-background/90 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground"}
              >
                {draft.prompt.length.toLocaleString()} / {MAX_RECAP_PROMPT_CHARS.toLocaleString()}
                {" · "}
                {(MAX_RECAP_PROMPT_CHARS - draft.prompt.length).toLocaleString()} left
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                className="rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => updateDraft((current) => ({ ...current, prompt: DEFAULT_RECAP_PROMPT }))}
                disabled={draft.prompt === DEFAULT_RECAP_PROMPT || settingsSaving}
              >
                Reset to default
              </button>
            </div>
            {isBlankRecapPrompt(draft.prompt) ? (
              <p role="alert" className="text-sm text-destructive">
                Prompt cannot be empty. Save is disabled so the default is not restored silently. Use Reset to default if you want the built-in instructions.
              </p>
            ) : null}
          </label>
          {settingsError ? <p role="alert" className="text-sm text-destructive">{settingsError}</p> : null}
          <div className="flex items-center justify-between gap-3 pt-8">
            <p role="status" className="text-xs text-muted-foreground">
              {settingsFormStatusLabel(settingsFormStatus(settingsSaving, settingsDirty))}
            </p>
            <button
              type="submit"
              className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!settingsDirty || settingsSaving || isBlankRecapPrompt(draft.prompt)}
            >
              Save settings
            </button>
          </div>
        </form>
        </>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "settings",
    title: "Recap behavior",
    description: "Choose the model, automatic behavior, cleanup, and prompt.",
    component: SettingsSection,
  });
  (app.slots as typeof app.slots & LegacyThreadHeaderActionSlot).experimental_threadHeaderAction({
    id: "recap",
    title: "Recap",
    component: RecapHeaderAction,
  });
  app.composer.customize({
    id: "recap-placeholder",
    scopes: ["thread"],
    experimental_placeholder: RecapComposerPlaceholder,
  });
  app.slots.commandPaletteAction({
    id: "generate",
    title: "Recap: show for this thread",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ threadId }) => {
      if (threadId === null) return;
      window.dispatchEvent(new CustomEvent(OPEN_RECAP_EVENT, { detail: { threadId } }));
    },
  });
});
