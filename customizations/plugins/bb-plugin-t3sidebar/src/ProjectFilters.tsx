import { useEffect, useState } from "react";
import {
  experimental_Icon as BbIcon,
  useRealtime,
  useRealtimeConnectionState,
} from "@get-bb/plugin-sdk/app";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import type { ActivityFilter, SortOrder } from "./preferences";
import { Icon } from "./components/Icon";
import { useSharedMotion } from "./sharedMotion";
import { ProjectIcon } from "./ProjectIcon";
import type { IconName } from "./components/Icon";
import { ProjectContextMenu } from "./ProjectContextMenu";
import { projectIconQueue } from "./projectIconQueue";
import { PROJECT_ICONS_CHANNEL } from "./projectIconChoice";
import { PROJECT_FILTER_STYLES } from "./projectFilterStyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { OTHERS_DROP } from "./moveToProject";
import { UNGROUPED, type GroupChip, type GroupFilter } from "./threadGroups";
import {
  combineActivity,
  EMPTY_THREAD_ACTIVITY,
  type ThreadActivitySummary,
} from "./threadActivity";

const FILTERS: readonly {
  value: ActivityFilter;
  label: string;
  description: string;
  count: keyof Pick<ThreadActivitySummary, "total" | "alwaysOn">;
}[] = [
  {
    value: "all",
    label: "All",
    description: "Every active thread",
    count: "total",
  },
  {
    value: "always-on",
    label: "Always on",
    description: "Threads with a listener that wakes them",
    count: "alwaysOn",
  },
];

export interface GroupChipsState {
  groups: readonly GroupChip[];
  ungrouped: number;
  total: number;
}

const SORT_MODES: readonly {
  order: SortOrder;
  label: string;
  hint: string;
  icon: IconName;
}[] = [
  {
    order: "newest",
    label: "Newest",
    hint: "Newest threads first",
    icon: "Clock",
  },
  {
    order: "active",
    label: "Last finished",
    hint: "Latest finished replies first",
    icon: "Activity",
  },
  {
    order: "needs",
    label: "Needs me",
    hint: "Waiting on you first, done last",
    icon: "Target",
  },
];

function SortMenu({
  sortOrder,
  onSortOrderChange,
}: {
  sortOrder: SortOrder;
  onSortOrderChange: (order: SortOrder) => void;
}) {
  const [open, setOpen] = useState(false);
  const current =
    SORT_MODES.find((mode) => mode.order === sortOrder) ?? SORT_MODES[0];
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={0} disableHoverableContent>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="t3-sort-toggle"
              aria-label={`Sort: ${current.label}`}
            >
              <Icon
                name={current.icon}
                className="size-3.5"
                aria-hidden="true"
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="end"
          sideOffset={6}
          className="t3-project-tooltip text-2xs"
        >
          <strong className="text-xs font-medium">Sort: {current.label}</strong>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" aria-label="Sort threads">
        {SORT_MODES.map((mode) => (
          <DropdownMenuItem
            key={mode.order}
            onSelect={() => {
              setOpen(false);
              onSortOrderChange(mode.order);
            }}
          >
            <Icon name={mode.icon} className="size-4" aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{mode.label}</span>
              <span className="text-2xs text-muted-foreground">
                {mode.hint}
              </span>
            </span>
            {mode.order === sortOrder ? (
              <Icon name="Check" className="size-4" aria-label="Selected" />
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function describeActivity(summary: ThreadActivitySummary): string {
  return `${summary.total} ${summary.total === 1 ? "thread" : "threads"} · ${summary.working} working · ${summary.done} done, unread · ${summary.waiting} waiting for input · ${summary.errors} failed`;
}

function ProjectOrbit() {
  const glow = useSharedMotion();
  const ring = useSharedMotion();
  return (
    <>
      <span className="t3-project-orbit" data-part="glow" {...glow}>
        <span className="t3-project-comet" />
      </span>
      <span className="t3-project-orbit" data-part="ring" {...ring}>
        <span className="t3-project-comet" />
      </span>
    </>
  );
}

function OthersMenu({
  projects,
  summaries,
  scope,
  onScopeChange,
  onShelvedChange,
}: {
  projects: readonly PluginSidebarProject[];
  summaries: ReadonlyMap<string, ThreadActivitySummary>;
  scope: string | null;
  onScopeChange: (projectId: string | null) => void;
  onShelvedChange: (projectId: string, shelved: boolean) => void;
}) {
  const summary = combineActivity(
    projects.map(
      (project) => summaries.get(project.id) ?? EMPTY_THREAD_ACTIVITY,
    ),
  );
  const selected = projects.find((project) => project.id === scope) ?? null;
  const label = `${projects.length} put-away ${projects.length === 1 ? "project" : "projects"}`;
  const [bringingBack, setBringingBack] = useState(false);
  return (
    <div
      className="t3-project-tile t3-project-others"
      data-t3-project-drop={OTHERS_DROP}
      data-selected={selected !== null}
      data-working={summary.working > 0}
      data-done={summary.done > 0}
      data-error={summary.errors > 0}
      data-waiting={summary.waiting > 0}
    >
      {summary.working > 0 ? <ProjectOrbit /> : null}
      <DropdownMenu
        modal={false}
        onOpenChange={(open) => {
          if (!open) setBringingBack(false);
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="t3-project-button text-xs"
            aria-label={`Others, ${label}${selected ? `, showing ${selected.name}` : ""}: ${describeActivity(summary)}`}
          >
            <span className="t3-project-icon" aria-hidden="true">
              {selected ? (
                <ProjectIcon
                  projectId={selected.id}
                  projectName={selected.name}
                  className="size-5 shrink-0 rounded-xs object-contain"
                />
              ) : (
                <Icon name="Archive" className="size-4" aria-hidden="true" />
              )}
            </span>
            <span
              className="t3-project-count text-2xs font-medium tabular-nums"
              aria-hidden="true"
            >
              {selected
                ? (summaries.get(selected.id)?.total ?? 0)
                : projects.length}
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label={bringingBack ? "Bring back" : "Others"}
        >
          {bringingBack ? (
            <>
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault();
                  setBringingBack(false);
                }}
              >
                <Icon
                  name="ChevronLeft"
                  className="size-4"
                  aria-hidden="true"
                />
                Bring back
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {projects.map((project) => (
                <DropdownMenuItem
                  key={project.id}
                  onSelect={() => onShelvedChange(project.id, false)}
                >
                  <ProjectIcon
                    projectId={project.id}
                    projectName={project.name}
                    className="size-4 shrink-0 rounded-xs object-contain"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {project.name}
                  </span>
                </DropdownMenuItem>
              ))}
            </>
          ) : null}
          {!bringingBack
            ? projects.map((project) => {
                const projectSummary =
                  summaries.get(project.id) ?? EMPTY_THREAD_ACTIVITY;
                return (
                  <DropdownMenuItem
                    key={project.id}
                    onSelect={() =>
                      onScopeChange(scope === project.id ? null : project.id)
                    }
                  >
                    <ProjectIcon
                      projectId={project.id}
                      projectName={project.name}
                      className="size-4 shrink-0 rounded-xs object-contain"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {project.name}
                    </span>
                    {needsYou(projectSummary) ? (
                      <span
                        className="size-1.5 rounded-full"
                        style={{ background: "var(--attention)" }}
                        aria-label="Needs you"
                      />
                    ) : null}
                    <span className="tabular-nums text-muted-foreground">
                      {projectSummary.total}
                    </span>
                  </DropdownMenuItem>
                );
              })
            : null}
          {!bringingBack ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault();
                  setBringingBack(true);
                }}
              >
                <Icon
                  name="ArrowTurnBackward"
                  className="size-4"
                  aria-hidden="true"
                />
                Bring back
                <Icon
                  name="ChevronLeft"
                  className="ml-auto size-3 rotate-180"
                  aria-hidden="true"
                />
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function needsYou(summary: ThreadActivitySummary): boolean {
  return summary.working + summary.waiting + summary.errors + summary.done > 0;
}

function GroupChips({
  groups,
  filter,
  onFilterChange,
}: {
  groups: GroupChipsState;
  filter: GroupFilter;
  onFilterChange: (filter: GroupFilter) => void;
}) {
  const chip = (
    value: GroupFilter,
    name: string,
    count: number,
    label = name,
  ) => (
    <button
      key={value ?? "all"}
      type="button"
      className="t3-group-chip text-2xs"
      aria-label={`${name} ${count}`}
      title={label === name ? undefined : name}
      aria-pressed={filter === value}
      onClick={() => onFilterChange(value)}
    >
      {label} <span className="tabular-nums">{count}</span>
    </button>
  );
  return (
    <div className="t3-group-chips" role="group" aria-label="Filter by group">
      {chip(null, "All", groups.total)}
      {groups.groups.map((group) => chip(group.id, group.name, group.count))}
      {groups.ungrouped > 0
        ? chip(UNGROUPED, "Ungrouped", groups.ungrouped, "*")
        : null}
    </div>
  );
}

function ProjectButton({
  project,
  summary,
  selected,
  isCurrent,
  shelved,
  onSelect,
  onScopeChange,
  onShelvedChange,
}: {
  project: PluginSidebarProject;
  summary: ThreadActivitySummary;
  selected: boolean;
  isCurrent: boolean;
  shelved: boolean;
  onSelect: () => void;
  onScopeChange: (projectId: string | null) => void;
  onShelvedChange: (shelved: boolean) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const description = describeActivity(summary);
  return (
    <ProjectContextMenu
      project={project}
      selected={selected}
      shelved={shelved}
      onShelvedChange={onShelvedChange}
      onScopeChange={onScopeChange}
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (open) setTooltipOpen(false);
      }}
    >
      <div
        className="t3-project-tile"
        data-t3-project-drop={project.id}
        data-selected={selected}
        data-current={isCurrent}
        data-shelved={shelved}
        data-working={summary.working > 0}
        data-done={summary.done > 0}
        data-error={summary.errors > 0}
        data-waiting={summary.waiting > 0}
      >
        {summary.working > 0 ? <ProjectOrbit /> : null}
        <Tooltip
          delayDuration={0}
          disableHoverableContent
          open={tooltipOpen && !menuOpen}
          onOpenChange={setTooltipOpen}
        >
          <TooltipTrigger asChild>
            <button
              type="button"
              className="t3-project-button text-xs"
              aria-label={`${project.name}: ${description}`}
              aria-pressed={selected}
              onClick={onSelect}
            >
              <span className="t3-project-icon" aria-hidden="true">
                <ProjectIcon
                  projectId={project.id}
                  projectName={project.name}
                  className="size-5 shrink-0 rounded-xs object-contain"
                />
              </span>
              <span
                className="t3-project-count text-2xs font-medium tabular-nums"
                aria-hidden="true"
              >
                {summary.total}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="start"
            sideOffset={7}
            className="t3-project-tooltip text-2xs"
          >
            <strong className="text-xs font-medium">{project.name}</strong>
            <span>{description}</span>
          </TooltipContent>
        </Tooltip>
      </div>
    </ProjectContextMenu>
  );
}

export function ProjectFilters({
  projects,
  shelvedProjectIds,
  onShelvedChange,
  summaries,
  scope,
  summary,
  activityFilter,
  onScopeChange,
  onActivityChange,
  sortOrder,
  onSortOrderChange,
  activeProjectId,
  retitleCount,
  retitling,
  onRetitle,
  showArchive,
  onShowArchiveChange,
  groups,
  groupFilter,
  onGroupFilterChange,
}: {
  projects: readonly PluginSidebarProject[];
  shelvedProjectIds: ReadonlySet<string>;
  onShelvedChange: (projectId: string, shelved: boolean) => void;
  summaries: ReadonlyMap<string, ThreadActivitySummary>;
  scope: string | null;
  summary: Readonly<ThreadActivitySummary>;
  activityFilter: ActivityFilter;
  onScopeChange: (projectId: string | null) => void;
  onActivityChange: (filter: ActivityFilter) => void;
  sortOrder: SortOrder;
  onSortOrderChange: (order: SortOrder) => void;
  activeProjectId: string | null;
  retitleCount: number;
  retitling: boolean;
  onRetitle: () => void;
  showArchive: boolean;
  onShowArchiveChange: (show: boolean) => void;
  groups: GroupChipsState | null;
  groupFilter: GroupFilter;
  onGroupFilterChange: (filter: GroupFilter) => void;
}) {
  const connection = useRealtimeConnectionState();
  const withThreads = projects.filter((project) => summaries.has(project.id));
  const shown = withThreads.filter(
    (project) => !shelvedProjectIds.has(project.id),
  );
  const shelved = withThreads.filter((project) =>
    shelvedProjectIds.has(project.id),
  );
  const tile = (project: PluginSidebarProject) => (
    <ProjectButton
      key={project.id}
      project={project}
      summary={summaries.get(project.id) ?? EMPTY_THREAD_ACTIVITY}
      selected={scope === project.id}
      isCurrent={project.id === activeProjectId}
      shelved={shelvedProjectIds.has(project.id)}
      onScopeChange={onScopeChange}
      onShelvedChange={(value) => onShelvedChange(project.id, value)}
      onSelect={() => onScopeChange(scope === project.id ? null : project.id)}
    />
  );
  useRealtime(PROJECT_ICONS_CHANNEL, () => projectIconQueue.invalidate());
  useEffect(() => {
    projectIconQueue.reload();
  }, [connection]);
  return (
    <div className="t3-project-filters shrink-0">
      <style>{PROJECT_FILTER_STYLES}</style>
      <TooltipProvider delayDuration={0}>
        <div
          className="t3-project-grid"
          role="group"
          aria-label="Filter by project"
        >
          {shown.map(tile)}
          {shelved.length > 0 ? (
            <OthersMenu
              projects={shelved}
              summaries={summaries}
              scope={scope}
              onScopeChange={onScopeChange}
              onShelvedChange={onShelvedChange}
            />
          ) : null}
        </div>
      </TooltipProvider>
      {groups !== null && groups.groups.length > 0 ? (
        <GroupChips
          groups={groups}
          filter={groupFilter}
          onFilterChange={onGroupFilterChange}
        />
      ) : null}
      <TooltipProvider delayDuration={0}>
        <div className="t3-filterbar">
          <div
            className="t3-activity-filters"
            role="group"
            aria-label="Filter threads"
          >
            {FILTERS.map(({ value, label, description, count }) => (
              <Tooltip key={value} delayDuration={0} disableHoverableContent>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="t3-activity-filter"
                    aria-pressed={activityFilter === value}
                    aria-label={`${label}: ${summary[count]} threads`}
                    onClick={() =>
                      onActivityChange(activityFilter === value ? "all" : value)
                    }
                  >
                    {value === "always-on" ? (
                      <BbIcon
                        name="AlwaysOnMark"
                        className="size-3.5"
                        aria-hidden
                      />
                    ) : (
                      <Icon
                        name="Layers"
                        className="size-3.5"
                        aria-hidden="true"
                      />
                    )}
                    <span
                      className="t3-activity-count text-2xs"
                      aria-hidden="true"
                    >
                      {summary[count]}
                    </span>
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  side="bottom"
                  align="center"
                  sideOffset={6}
                  className="t3-project-tooltip text-2xs"
                >
                  <strong className="text-xs font-medium">{label}</strong>
                  <span>{description}</span>
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
          <Tooltip delayDuration={0} disableHoverableContent>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="t3-sort-toggle"
                aria-label="Archived threads"
                aria-pressed={showArchive}
                onClick={() => onShowArchiveChange(!showArchive)}
              >
                <Icon name="Archive" className="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent
              side="bottom"
              align="end"
              sideOffset={6}
              className="t3-project-tooltip text-2xs"
            >
              <strong className="text-xs font-medium">Archived</strong>
              <span>
                {showArchive
                  ? "Back to active threads"
                  : "Browse archived threads for the selected project"}
              </span>
            </TooltipContent>
          </Tooltip>
          <Tooltip delayDuration={0} disableHoverableContent>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="t3-sort-toggle"
                aria-label={`Retitle ${retitleCount} visible ${retitleCount === 1 ? "thread" : "threads"}`}
                aria-busy={retitling}
                disabled={retitling || retitleCount === 0}
                onClick={onRetitle}
              >
                <Icon
                  name={retitling ? "Loading" : "Edit"}
                  className={retitling ? "size-3.5 animate-spin" : "size-3.5"}
                  aria-hidden="true"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent
              side="bottom"
              align="end"
              sideOffset={6}
              className="t3-project-tooltip text-2xs"
            >
              <strong className="text-xs font-medium">Retitle visible</strong>
              <span>
                Rename the {retitleCount} visible{" "}
                {retitleCount === 1 ? "thread" : "threads"} from their latest
                messages. Frozen titles stay.
              </span>
            </TooltipContent>
          </Tooltip>
          <SortMenu
            sortOrder={sortOrder}
            onSortOrderChange={onSortOrderChange}
          />
        </div>
      </TooltipProvider>
    </div>
  );
}
