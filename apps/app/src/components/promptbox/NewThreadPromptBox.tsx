import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  findLocalPathProjectSourceForHost,
  type Host,
  type ProjectSource,
} from "@bb/domain";
import type {
  SystemEnvironmentProvider,
  SystemMachineProvider,
} from "@bb/server-contract";
import { PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID } from "@bb/client-core";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_COMPACT_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { LIST_HOVER_TRANSITION } from "@bb/shared-ui/motion";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
} from "@bb/shared-ui/option-display";
import {
  MachineSwitch,
  machineSwitchHosts,
  machineUnavailableReason,
} from "@/components/pickers/MachineSwitch";
import type { ComposerView } from "@get-bb/plugin-sdk";
import type { ComposerSubmitExtras } from "@get-bb/plugin-sdk/internal/composer-handle";
import type { ComposerTextEffectSource } from "@/lib/composer-text-effects";
import { ComposerBannersSlot } from "@/components/plugin/PluginComposerBanners";
import { PROMPT_STACK_TRACK_CLASS } from "@/components/promptbox/banner/PromptStackCard";
import {
  composerScopeIdentity,
  type ComposerDraftStore,
  type PluginComposerHost,
  usePluginComposerStaticViewModel,
} from "@/components/plugin/plugin-composer-host";
import {
  ComposerExtensionHost,
  useComposerExtensionController,
} from "@/components/plugin/ComposerExtensionHost";
import {
  ExecutionControls,
  type ExecutionControlsProps,
  type ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import {
  DEFAULT_COMPOSER_SCOPE,
  ComposerBox,
  type AttachmentsConfig,
  type HistoryConfig,
  type MentionMenuPlacement,
  type PromptBoxAction,
  type PromptBoxHandle,
  type TypeaheadConfig,
} from "@/components/promptbox/ComposerBox";
import { usePromptModePermissionDisplay } from "@/components/promptbox/usePromptModePermissionDisplay";
import { usePromptVoice } from "@/components/promptbox/usePromptVoice";
import {
  EnvironmentPickerUI,
  type EnvironmentPickerMachines,
  type EnvironmentPickerUIProps,
} from "@/components/pickers/EnvironmentPicker";
import { MachinePickerUI } from "@/components/pickers/MachinePicker";
import { parseEnvironmentValue } from "@/components/pickers/environment-picker-value";
import { PermissionModePicker } from "@/components/pickers/PermissionModePicker";
import {
  ProjectSelector,
  type ProjectSelectorCreateProjectConfig,
  type ProjectSelectorOption,
} from "@/components/pickers/ProjectSelector";
import {
  ReuseEnvironmentPicker,
  type ReuseThreadOption,
} from "@/components/pickers/ReuseEnvironmentPicker";
import {
  selectHosts,
  selectPrimaryHost,
  useHosts,
} from "@/hooks/queries/host-queries";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { usePluginCheckoutState } from "@/components/plugin/usePluginBranchPickerState";

const NEW_THREAD_PROMPT_BOX_MIN_HEIGHT = 80;

export interface NewThreadEnvironmentConfig {
  hidden?: boolean;
  projectId?: string | null;
  value: string;
  sources: readonly ProjectSource[];
  host: EnvironmentPickerUIProps["host"];
  isLocal: EnvironmentPickerUIProps["isLocal"];
  machines?: EnvironmentPickerMachines | null;
  onRequestMachineSetup?: (host: Host) => void;
  disabled?: boolean;
  isLoading?: boolean;
  providers?: readonly SystemEnvironmentProvider[];
  providersByHostId?: EnvironmentPickerUIProps["providersByHostId"];
  machineProviders?: readonly SystemMachineProvider[];
  selectedProviderHostId?: string | null;
  inputsControlProviderIds?: ReadonlySet<string>;
  onSelectProvider?: EnvironmentPickerUIProps["onSelectProvider"];
  onSelectHost?: EnvironmentPickerUIProps["onSelectHost"];
  onSelectReuse?: EnvironmentPickerUIProps["onSelectReuse"];
}

export interface NewThreadWorktreeConfig {
  options: readonly ReuseThreadOption[];
  value: string | null;
  onChange: (environmentId: string) => void;
  disabled?: boolean;
}

export interface NewThreadProjectConfig {
  projects: readonly ProjectSelectorOption[];
  value: string | null;
  onChange: (projectId: string | null) => void;
  allowNoProject?: boolean;
  noProjectLabel?: string;
  noProjectIcon?: string;
  createProject?: ProjectSelectorCreateProjectConfig;
  disabled?: boolean;
  isLoading?: boolean;
  showChevronWhenDisabled?: boolean;
}

export interface NewThreadModeConfig {
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  permission: ExecutionPermissionConfig;
  sessionOptionsControl?: ReactNode;
  environmentProviderInputsSlot?: ReactNode;
  machineProviderInputsSlot?: ReactNode;
  banner?: ReactNode;
}

interface NewThreadPromptBoxUIProps {
  id?: string;

  draft: ComposerDraftStore;
  onSubmit: (extras?: ComposerSubmitExtras) => void | Promise<void>;
  focusRequest?: string;
  isSubmitting: boolean;
  disabled: boolean;
  disabledReason?: string;
  autoFocus?: boolean;
  pluginComposerHost?: PluginComposerHost | null;
  textEffects?: readonly ComposerTextEffectSource[];
  placeholder?: string;

  history: HistoryConfig;
  typeahead: TypeaheadConfig;
  attachments: AttachmentsConfig;
  promptActions?: readonly PromptBoxAction[];
  mentionMenuPlacement: MentionMenuPlacement;

  modeConfig: NewThreadModeConfig;

  project?: NewThreadProjectConfig;
  execution: ExecutionControlsProps;
}

function getNewThreadPromptPlaceholder(isProjectless: boolean): string {
  return isProjectless
    ? "Ask anything."
    : "Ask anything. @ to mention files, folders, or sections";
}

export const NewThreadPromptBoxUI = memo(function NewThreadPromptBoxUI({
  id,
  draft,
  onSubmit,
  focusRequest,
  isSubmitting,
  disabled,
  disabledReason,
  autoFocus,
  pluginComposerHost,
  textEffects,
  placeholder: placeholderOverride,
  history,
  typeahead,
  attachments,
  promptActions,
  mentionMenuPlacement,
  modeConfig,
  project,
  execution,
}: NewThreadPromptBoxUIProps) {
  const promptBoxRef = useRef<PromptBoxHandle>(null);
  useEffect(() => {
    if (focusRequest === undefined) return;
    promptBoxRef.current?.focusEnd();
  }, [focusRequest]);
  const focusDefault = useCallback(() => {
    promptBoxRef.current?.focusEnd();
    return promptBoxRef.current !== null;
  }, []);
  const voice = usePromptVoice(
    promptBoxRef,
    pluginComposerHost
      ? { ...pluginComposerHost, submit: () => onSubmit() }
      : undefined,
    pluginComposerHost ? composerScopeIdentity(pluginComposerHost.scope) : null,
  );
  const [composerLayout, setComposerLayout] =
    useState<ComposerView["layout"]>("expanded");
  const composerView = usePluginComposerStaticViewModel({
    scope: pluginComposerHost?.scope ?? DEFAULT_COMPOSER_SCOPE,
    layout: composerLayout,
    isRunning: false,
    isSubmitting,
  });
  const controller = useComposerExtensionController({
    host: pluginComposerHost ?? null,
    view: composerView,
    draft,
    focusDefault,
  });

  return (
    <ComposerExtensionHost
      controller={controller}
      defaultRenderer={
        <DefaultNewThreadComposer
          id={id}
          draft={draft}
          onSubmit={onSubmit}
          promptBoxRef={promptBoxRef}
          isSubmitting={isSubmitting}
          disabled={disabled}
          disabledReason={disabledReason}
          autoFocus={autoFocus}
          textEffects={textEffects}
          placeholder={placeholderOverride}
          history={history}
          typeahead={typeahead}
          attachments={attachments}
          promptActions={promptActions}
          mentionMenuPlacement={mentionMenuPlacement}
          modeConfig={modeConfig}
          project={project}
          execution={execution}
          voice={voice}
          onComposerLayoutChange={setComposerLayout}
          onFocusCommand={controller.focus}
        />
      }
    />
  );
});

interface DefaultNewThreadComposerProps extends Omit<
  NewThreadPromptBoxUIProps,
  "pluginComposerHost"
> {
  promptBoxRef: RefObject<PromptBoxHandle | null>;
  voice: ReturnType<typeof usePromptVoice>;
  onComposerLayoutChange: (layout: ComposerView["layout"]) => void;
  onFocusCommand: () => void;
}

const DefaultNewThreadComposer = memo(function DefaultNewThreadComposer({
  id,
  draft,
  onSubmit,
  promptBoxRef,
  isSubmitting,
  disabled,
  disabledReason,
  autoFocus,
  textEffects,
  placeholder: placeholderOverride,
  history,
  typeahead,
  attachments,
  promptActions,
  mentionMenuPlacement,
  modeConfig,
  project,
  execution,
  voice,
  onComposerLayoutChange,
  onFocusCommand,
}: DefaultNewThreadComposerProps) {
  const isProjectlessPrompt = project?.value === null;
  const placeholder =
    placeholderOverride ?? getNewThreadPromptPlaceholder(isProjectlessPrompt);
  const { permissionDisplayOverride, permissionPickerDisabledByPlanMode } =
    usePromptModePermissionDisplay({
      execution,
      draft,
      activePromptMode: null,
    });
  const submitTitle = isSubmitting
    ? "Submitting..."
    : execution.model.isLoading
      ? "Loading models..."
      : "Submit (Enter)";

  return (
    <div
      data-app-composer=""
      data-app-composer-role="primary"
      data-promptbox-shell=""
      className="w-full"
    >
      <div
        className={`mb-2 hidden gap-2 has-[>:not(:empty)]:grid ${PROMPT_STACK_TRACK_CLASS}`}
      >
        <ComposerBannersSlot ownerPlacement="before">
          {modeConfig.banner}
        </ComposerBannersSlot>
      </div>
      <ComposerBox
        id={id}
        promptBoxRef={promptBoxRef}
        draft={draft}
        onSubmit={onSubmit}
        textEffects={textEffects}
        onComposerLayoutChange={onComposerLayoutChange}
        history={history}
        typeahead={typeahead}
        mentionMenuPlacement={mentionMenuPlacement}
        attachments={attachments}
        promptActions={promptActions}
        voice={voice}
        submission={{
          isSubmitting,
          disabled,
          disabledReason,
          title: submitTitle,
        }}
        autoFocus={autoFocus}
        onFocusCommand={onFocusCommand}
        surface="new-thread"
        minHeight={NEW_THREAD_PROMPT_BOX_MIN_HEIGHT}
        placeholder={placeholder}
        executionControls={<ExecutionControls {...execution} />}
      />
      <div
        data-new-thread-footer=""
        className="mt-1 flex select-none items-center justify-between gap-2 px-3.5 max-md:mt-0 max-md:flex-wrap max-md:gap-1 max-md:px-1"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 max-md:min-w-[min(100%,11.5rem)]">
          {project ? (
            <ProjectSelector
              projects={project.projects}
              value={project.value}
              onChange={project.onChange}
              allowNoProject={project.allowNoProject ?? false}
              noProjectLabel={project.noProjectLabel}
              noProjectIcon={project.noProjectIcon}
              createProject={project.createProject}
              disabled={project.disabled}
              isLoading={project.isLoading}
              showChevronWhenDisabled={project.showChevronWhenDisabled}
              className="shrink-0"
            />
          ) : null}
          {modeConfig.environment.hidden === true ? null : (
            <EnvironmentSlot
              projectless={project?.value === null}
              environment={modeConfig.environment}
              worktree={modeConfig.worktree}
              environmentProviderInputsSlot={
                modeConfig.environmentProviderInputsSlot
              }
              machineProviderInputsSlot={modeConfig.machineProviderInputsSlot}
            />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 max-md:ml-auto">
          {modeConfig.sessionOptionsControl}
          <PermissionModePicker
            value={modeConfig.permission.value}
            options={modeConfig.permission.options}
            onChange={modeConfig.permission.onChange}
            supported={modeConfig.permission.supported}
            disabled={permissionPickerDisabledByPlanMode}
            showChevronWhenDisabled={permissionPickerDisabledByPlanMode}
            displayOverride={permissionDisplayOverride}
          />
        </div>
      </div>
    </div>
  );
});

interface EnvironmentSlotProps {
  projectless: boolean;
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  environmentProviderInputsSlot?: ReactNode;
  machineProviderInputsSlot?: ReactNode;
}

export function EnvironmentSlot({
  projectless,
  environment,
  worktree,
  environmentProviderInputsSlot,
  machineProviderInputsSlot,
}: EnvironmentSlotProps) {
  const providers = (environment.providers ?? []).filter(
    (provider) => provider.requires.projectless === projectless,
  );
  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(environment.value),
    [environment.value],
  );
  const selectedProvider =
    parsedEnvironment?.type === "provider"
      ? providers.find(
          (provider) => provider.id === parsedEnvironment.environmentProviderId,
        )
      : undefined;
  const showReuseEnvironmentPicker = parsedEnvironment?.type === "reuse";
  const [environmentPickerOpen, setEnvironmentPickerOpen] = useState(false);
  const [environmentControlsShown, setEnvironmentControlsShown] =
    useState(false);
  const switchHosts = projectless
    ? null
    : machineSwitchHosts(environment.machines?.hosts);
  const selectedHostId = environment.selectedProviderHostId ?? null;
  const showMachineSwitch =
    switchHosts !== null &&
    environment.onSelectHost !== undefined &&
    selectedProvider !== undefined &&
    !selectedProvider.machineProviderId &&
    switchHosts.some((host) => host.id === selectedHostId);
  const checkout = usePluginCheckoutState({
    hostId: selectedHostId,
    projectId:
      showMachineSwitch &&
      selectedProvider.id === PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID
        ? (environment.projectId ?? null)
        : null,
  });
  const offMainBranch =
    checkout.currentBranch !== null &&
    checkout.defaultBranch !== null &&
    checkout.currentBranch !== checkout.defaultBranch
      ? checkout.currentBranch
      : null;
  const showEnvironmentPicker =
    !projectless ||
    environment.isLoading ||
    providers.length > 1 ||
    showReuseEnvironmentPicker ||
    selectedProvider?.machineInputs != null ||
    environmentPickerOpen;
  if (!showEnvironmentPicker) {
    return <ProjectlessMachineSlot environment={environment} />;
  }

  const trailingControls = [
    showReuseEnvironmentPicker ? (
      <ReuseEnvironmentPicker
        key="reuse"
        muted
        options={worktree.options}
        value={worktree.value}
        onChange={worktree.onChange}
        disabled={worktree.disabled}
      />
    ) : null,
    selectedProvider?.machineInputs !== undefined &&
    selectedProvider.machineInputs !== null &&
    machineProviderInputsSlot != null ? (
      <Fragment key="machine-inputs">{machineProviderInputsSlot}</Fragment>
    ) : null,
    selectedProvider !== undefined &&
    selectedProvider.inputs !== null &&
    environmentProviderInputsSlot != null ? (
      <Fragment key="environment-inputs">
        {environmentProviderInputsSlot}
      </Fragment>
    ) : null,
  ].filter((control) => control !== null);

  const environmentPicker = (
    <EnvironmentPickerUI
      value={environment.value}
      projectless={projectless}
      open={environmentPickerOpen}
      onOpenChange={setEnvironmentPickerOpen}
      sources={environment.sources}
      host={environment.host}
      isLocal={environment.isLocal}
      machines={showMachineSwitch ? null : environment.machines}
      {...(!projectless &&
      !showMachineSwitch &&
      environment.onRequestMachineSetup
        ? { onRequestMachineSetup: environment.onRequestMachineSetup }
        : {})}
      disabled={environment.disabled}
      isLoading={environment.isLoading}
      providers={providers}
      providersByHostId={environment.providersByHostId}
      selectedProviderHostId={environment.selectedProviderHostId}
      inputsControlProviderIds={environment.inputsControlProviderIds}
      onSelectProvider={environment.onSelectProvider}
      onSelectHost={environment.onSelectHost}
      onSelectReuse={environment.onSelectReuse}
      className="shrink-0"
      muted
    />
  );
  const separatedTrailingControls = (
    <>
      {trailingControls.length > 0 ? (
        <span
          aria-hidden
          data-promptbox-where-separator=""
          className="mx-0.5 h-3.5 w-px shrink-0 bg-border"
        />
      ) : null}
      {trailingControls}
    </>
  );

  if (showMachineSwitch) {
    const providersOnHost = (hostId: string) =>
      (environment.providersByHostId?.get(hostId) ?? []).filter(
        (provider) =>
          !provider.machineProviderId &&
          provider.availability?.status !== "unavailable" &&
          provider.requires.projectless === projectless,
      );
    const needsSetup = (host: Host) =>
      environment.onRequestMachineSetup !== undefined &&
      findLocalPathProjectSourceForHost(environment.sources, host.id) ===
        undefined;
    const switchReason = (host: Host) =>
      machineUnavailableReason(host) ??
      (providersOnHost(host.id).length > 0 || needsSetup(host)
        ? null
        : `This project isn't set up on ${host.name}`);
    const switchMachine = (host: Host) => {
      if (providersOnHost(host.id).length > 0) {
        environment.onSelectHost?.(host.id);
      } else if (needsSetup(host)) {
        environment.onRequestMachineSetup?.(host);
      }
    };
    const controlsShown = environmentControlsShown || environmentPickerOpen;
    const customEnvironment =
      selectedProvider.id !== PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID;
    return (
      <div
        data-promptbox-where-chip=""
        className="flex min-w-0 shrink items-center"
      >
        <MachineSwitch
          hosts={switchHosts}
          selectedHostId={selectedHostId}
          unavailableReason={switchReason}
          onSelect={switchMachine}
          disabled={environment.disabled}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={
            controlsShown
              ? "Hide environment and branch"
              : "Show environment and branch"
          }
          aria-expanded={controlsShown}
          onClick={() => setEnvironmentControlsShown(!controlsShown)}
          className={cn(
            OPTION_BASE_CLASS_NAME,
            OPTION_INTERACTIVE_CLASS_NAME,
            LIST_HOVER_TRANSITION,
            "min-w-0 shrink text-subtle-foreground hover:text-foreground",
          )}
        >
          {!controlsShown && customEnvironment ? (
            <span className="min-w-0 truncate">
              {selectedProvider.displayName}
            </span>
          ) : !controlsShown && offMainBranch !== null ? (
            <span
              data-testid="off-main-branch"
              className="flex min-w-0 items-center gap-1 text-foreground"
            >
              <Icon
                name="GitBranch"
                className={cn(
                  "shrink-0",
                  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
                )}
              />
              <span
                className="min-w-0 truncate"
                title={`This project's folder is on ${offMainBranch}, not ${checkout.defaultBranch}`}
              >
                {offMainBranch}
              </span>
            </span>
          ) : null}
          <Icon
            name="ChevronRight"
            className={cn(
              "shrink-0 transition-transform motion-reduce:transition-none",
              COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
              controlsShown && "rotate-180",
            )}
          />
        </Button>
        <span
          data-testid="environment-controls"
          hidden={!controlsShown}
          className={cn(controlsShown ? "contents" : "hidden")}
        >
          {environmentPicker}
          {separatedTrailingControls}
        </span>
      </div>
    );
  }

  return (
    <div
      data-promptbox-where-chip=""
      className="flex min-w-0 shrink items-center"
    >
      {environmentPicker}
      {separatedTrailingControls}
    </div>
  );
}

interface ProjectlessMachineSlotProps {
  environment: NewThreadEnvironmentConfig;
}

export function ProjectlessMachineSlot({
  environment,
}: ProjectlessMachineSlotProps) {
  const machines = environment.machines ?? null;
  const selectedProviderHostId = environment.selectedProviderHostId ?? null;
  const machineHosts = machines?.hosts;
  const availableHosts = useMemo(() => {
    const selectable = selectHosts(machineHosts, "persistent");
    const selected = machineHosts?.find(
      (candidate) => candidate.id === selectedProviderHostId,
    );
    return selected === undefined ||
      selectable.some((candidate) => candidate.id === selected.id)
      ? selectable
      : [...selectable, selected];
  }, [machineHosts, selectedProviderHostId]);
  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(environment.value),
    [environment.value],
  );
  const selectedProvider =
    parsedEnvironment?.type === "provider"
      ? environment.providers?.find(
          (provider) => provider.id === parsedEnvironment.environmentProviderId,
        )
      : undefined;
  const handleSelectProvider = environment.onSelectProvider;
  const handleMachineChange = useCallback(
    (hostId: string) => {
      if (
        selectedProvider !== undefined &&
        handleSelectProvider !== undefined
      ) {
        handleSelectProvider(selectedProvider, hostId);
      }
    },
    [handleSelectProvider, selectedProvider],
  );
  if (
    selectedProvider?.machineProviderId ||
    !machines ||
    availableHosts.length <= 1
  ) {
    return null;
  }
  const switchHosts = machineSwitchHosts(availableHosts);
  if (switchHosts !== null) {
    return (
      <MachineSwitch
        hosts={switchHosts}
        selectedHostId={
          (selectedProvider !== undefined ? selectedProviderHostId : null) ??
          machines.primaryHostId
        }
        unavailableReason={machineUnavailableReason}
        onSelect={(host) => handleMachineChange(host.id)}
        disabled={environment.disabled}
      />
    );
  }
  return (
    <MachinePickerUI
      hosts={availableHosts}
      localDaemonHostId={machines.localDaemonHostId}
      primaryHostId={machines.primaryHostId}
      selectedHostId={
        selectedProvider !== undefined
          ? (environment.selectedProviderHostId ?? null)
          : null
      }
      onChange={handleMachineChange}
      disabled={environment.disabled}
      className="shrink-0"
      muted
      machineProviders={environment.machineProviders}
    />
  );
}

type NewThreadConnectedEnvironmentConfig = Omit<
  NewThreadEnvironmentConfig,
  "host" | "isLocal" | "machines"
>;

type NewThreadConnectedModeConfig = Omit<NewThreadModeConfig, "environment"> & {
  environment: NewThreadConnectedEnvironmentConfig;
};

export interface NewThreadPromptBoxProps extends Omit<
  NewThreadPromptBoxUIProps,
  "modeConfig"
> {
  modeConfig: NewThreadConnectedModeConfig;
}

export function NewThreadPromptBox({
  modeConfig: threadConfig,
  ...rest
}: NewThreadPromptBoxProps) {
  const { data: hosts } = useHosts();
  const systemConfigQuery = useSystemConfig();
  const { providers: machineProviders } = useSystemMachineProviders();
  const primaryHostId = systemConfigQuery.data?.primaryHostId ?? null;
  const availableHosts = useMemo(
    () => selectHosts(hosts, "persistent"),
    [hosts],
  );
  const primaryHost = useMemo(
    () => selectPrimaryHost(availableHosts, primaryHostId),
    [availableHosts, primaryHostId],
  );
  const { isLocalDaemonHost, localDaemonHostId } = useHostDaemon();

  const parsedEnvironment = parseEnvironmentValue(
    threadConfig.environment.value,
  );
  const selectedEnvironmentHostId =
    parsedEnvironment?.type === "provider"
      ? (threadConfig.environment.selectedProviderHostId ?? null)
      : null;
  const selectedHost =
    selectedEnvironmentHostId !== null
      ? (availableHosts.find((host) => host.id === selectedEnvironmentHostId) ??
        primaryHost)
      : primaryHost;
  const isLocalHost = selectedHost ? isLocalDaemonHost(selectedHost.id) : false;
  const machines = useMemo<EnvironmentPickerMachines | null>(
    () =>
      hosts
        ? { hosts: availableHosts, localDaemonHostId, primaryHostId }
        : null,
    [availableHosts, hosts, localDaemonHostId, primaryHostId],
  );

  const uiEnvironment = useMemo(
    () => ({
      ...threadConfig.environment,
      machineProviders:
        threadConfig.environment.machineProviders ?? machineProviders,
      host: selectedHost,
      isLocal: isLocalHost,
      machines,
    }),
    [
      threadConfig.environment,
      machineProviders,
      selectedHost,
      isLocalHost,
      machines,
    ],
  );
  return (
    <NewThreadPromptBoxUI
      {...rest}
      modeConfig={{ ...threadConfig, environment: uiEnvironment }}
    />
  );
}
