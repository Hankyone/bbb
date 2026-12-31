import { useEffect, useMemo, useState } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "./components/Icon";
import { cn } from "./lib/utils";
import { ProjectFilters } from "./ProjectFilters";
import { ArchiveList } from "./ArchiveList";
import {
  PersonalProjectIdContext,
  effectiveGroupFilter,
  groupChips,
  inGroup,
  type GroupFilter,
} from "./threadGroups";
import { ThreadCard } from "./ThreadCard";
import { SlimRow } from "./SlimRow";
import { useLifecycle } from "./useLifecycle";
import { TRAILING_GLYPH_BOX_CLASS } from "./StatusSlot";
import {
  createChildThreadIndex,
  filterByProject,
  hideChildrenOfVisibleParents,
  mergeSettledThreads,
  partitionPinned,
  sortByCreatedAtDescending,
  sortByFinishedAtDescending,
} from "./inbox";
import { sortByNeed, usualPlaces } from "./cardStatus";
import { useRecapStatuses } from "./recapStatus";
import {
  EMPTY_THREAD_ACTIVITY,
  summarizeThreadActivity,
  withoutShelvedProjects,
} from "./threadActivity";
import { useAlwaysOnThreadIds } from "./useAlwaysOnThreadIds";

import {
  useSidebarPreferences,
  useSidebarPreferencesSync,
} from "./useSidebarPreferences";

import { ProjectPickerDialog } from "./ProjectPickerDialog";
import { useThreadDrag } from "./useThreadDrag";
import { setProjectScope, useProjectScope } from "./projectScope";
import { useRetitle } from "./useRetitle";
import { FrozenTitlesContext, useFrozenTitlesState } from "./useFrozenTitles";

const NO_CHILD_THREADS: readonly PluginSidebarThread[] = [];
const NO_THREAD_IDS: readonly string[] = [];

export function ThreadInbox(props: PluginThreadListProps) {
  useSidebarPreferencesSync();
  return <ThreadInboxContent {...props} />;
}

function ThreadInboxContent({
  activeThreadId,
  onNavigate,
}: PluginThreadListProps) {
  const { status, threads, projects, sections } = useSidebarThreads();
  const lifecycle = useLifecycle(threads);
  const [indexChildThreads] = useState(createChildThreadIndex);
  const childThreads = useMemo(
    () => indexChildThreads(threads),
    [indexChildThreads, threads],
  );
  const [pickingProjectFor, setPickingProjectFor] =
    useState<PluginSidebarThread | null>(null);
  const onPointerDownCapture = useThreadDrag({
    threads,
    projects,
    onPickProject: setPickingProjectFor,
  });
  const { preferences, update } = useSidebarPreferences();
  const projectScope = useProjectScope();
  const { pending: retitling, retitle } = useRetitle();
  const frozenTitles = useFrozenTitlesState();
  const [showArchive, setShowArchive] = useState(false);
  const [groupFilter, setGroupFilter] = useState<GroupFilter>(null);
  const alwaysOnThreadIds = useAlwaysOnThreadIds();
  const activity = useMemo(
    () =>
      summarizeThreadActivity(
        threads.filter((thread) => lifecycle.shelfFor(thread) === "active"),
        alwaysOnThreadIds,
      ),
    [alwaysOnThreadIds, lifecycle, threads],
  );
  const shelvedProjectIds = useMemo(
    () => new Set(preferences.shelvedProjectIds),
    [preferences.shelvedProjectIds],
  );
  const scope =
    projectScope &&
    projects.some((project) => project.id === projectScope) &&
    activity.byProject.has(projectScope)
      ? projectScope
      : null;
  const personalProjectId =
    projects.find((project) => project.isPersonal)?.id ?? null;
  const groups = useMemo(
    () =>
      scope !== null && scope === personalProjectId
        ? groupChips(
            threads.filter((thread) => lifecycle.shelfFor(thread) === "active"),
            sections,
            scope,
          )
        : null,
    [lifecycle, personalProjectId, scope, sections, threads],
  );
  const activeGroup =
    groups === null
      ? null
      : effectiveGroupFilter(groupFilter, groups.groups, groups.ungrouped);
  const unshelvedActivity = useMemo(
    () =>
      shelvedProjectIds.size === 0
        ? activity.total
        : summarizeThreadActivity(
            withoutShelvedProjects(
              threads.filter(
                (thread) => lifecycle.shelfFor(thread) === "active",
              ),
              shelvedProjectIds,
              null,
            ),
            alwaysOnThreadIds,
          ).total,
    [activity, alwaysOnThreadIds, lifecycle, shelvedProjectIds, threads],
  );
  const activitySummary =
    scope === null
      ? unshelvedActivity
      : (activity.byProject.get(scope) ?? EMPTY_THREAD_ACTIVITY);
  const [nowMinute, setNowMinute] = useState(() =>
    Math.floor(Date.now() / 60_000),
  );
  useEffect(() => {
    const timer = setInterval(
      () => setNowMinute(Math.floor(Date.now() / 60_000)),
      60_000,
    );
    return () => clearInterval(timer);
  }, []);
  const now = nowMinute * 60_000;
  const { showSnoozed, showSettled, activityFilter, sortOrder } = preferences;
  const recaps = useRecapStatuses(
    useMemo(
      () =>
        sortOrder === "needs"
          ? threads.map((thread) => thread.id)
          : NO_THREAD_IDS,
      [sortOrder, threads],
    ),
  );
  const sortThreads = useMemo((): ((
    list: readonly PluginSidebarThread[],
  ) => PluginSidebarThread[]) => {
    if (sortOrder === "needs")
      return (list) => sortByNeed(list, childThreads, recaps);
    return sortOrder === "newest"
      ? sortByCreatedAtDescending
      : sortByFinishedAtDescending;
  }, [childThreads, recaps, sortOrder]);

  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  const groupNameById = useMemo(
    () => new Map(sections.map((section) => [section.id, section.name])),
    [sections],
  );
  const groupNameFor = (thread: PluginSidebarThread) =>
    thread.projectId === personalProjectId && thread.sectionId !== null
      ? (groupNameById.get(thread.sectionId) ?? null)
      : null;

  const usualPlaceByProject = useMemo(() => usualPlaces(threads), [threads]);

  const activeProjectId = useMemo(() => {
    const active = threads.find((thread) => thread.id === activeThreadId);
    return active?.projectId ?? null;
  }, [threads, activeThreadId]);

  const { pinned, inbox, snoozed, settled } = useMemo(() => {
    const inView = (thread: PluginSidebarThread) =>
      activityFilter === "all" || alwaysOnThreadIds.has(thread.id);
    const scoped = withoutShelvedProjects(
      filterByProject(threads, scope),
      shelvedProjectIds,
      scope,
    ).filter((thread) => inView(thread) && inGroup(thread, activeGroup));
    const matched = hideChildrenOfVisibleParents(scoped);
    const active: typeof matched = [];
    const onSnoozeShelf: typeof matched = [];
    const onSettledShelf: typeof matched = [];
    for (const thread of matched) {
      const shelf = lifecycle.shelfFor(thread);
      if (shelf === "snoozed") onSnoozeShelf.push(thread);
      else if (shelf === "settled") onSettledShelf.push(thread);
      else active.push(thread);
    }
    const split = partitionPinned(active);
    const archivedSettled = withoutShelvedProjects(
      filterByProject(lifecycle.settledThreads, scope),
      shelvedProjectIds,
      scope,
    ).filter((thread) => inView(thread) && inGroup(thread, activeGroup));
    return {
      pinned: sortThreads(split.pinned),
      inbox: sortThreads(split.inbox),
      snoozed: [...onSnoozeShelf].sort(
        (left, right) =>
          (lifecycle.wakeAtFor(left) ?? 0) - (lifecycle.wakeAtFor(right) ?? 0),
      ),
      settled: mergeSettledThreads(
        onSettledShelf,
        archivedSettled,
        lifecycle.settledAtFor,
      ),
    };
  }, [
    activeGroup,
    activityFilter,
    alwaysOnThreadIds,
    lifecycle,
    scope,
    shelvedProjectIds,
    sortThreads,
    threads,
  ]);
  const activeThreadIdIn = (threadId: string) =>
    threadId === activeThreadId ||
    childThreads.get(threadId)?.some((child) => child.id === activeThreadId)
      ? activeThreadId
      : null;
  const visibleThreadIds = [
    ...pinned,
    ...inbox,
    ...(showSnoozed ? snoozed : []),
    ...(showSettled ? settled : []),
  ]
    .map((thread) => thread.id)
    .filter((threadId) => !frozenTitles.frozen.has(threadId));

  return (
    <FrozenTitlesContext.Provider value={frozenTitles}>
      <PersonalProjectIdContext.Provider value={personalProjectId}>
        <div
          onDragStartCapture={(event) => event.preventDefault()}
          onPointerDownCapture={onPointerDownCapture}
          className="flex min-h-0 flex-1 flex-col [&_[data-t3-drop-target]]:ring-2 [&_[data-t3-drop-target]]:ring-sidebar-ring"
        >
          <ProjectFilters
            projects={projects}
            shelvedProjectIds={shelvedProjectIds}
            onShelvedChange={(projectId, value) =>
              update({ key: "projectShelved", projectId, value })
            }
            summaries={activity.byProject}
            scope={scope}
            summary={activitySummary}
            activityFilter={activityFilter}
            onScopeChange={setProjectScope}
            onActivityChange={(value) =>
              update({ key: "activityFilter", value })
            }
            sortOrder={sortOrder}
            onSortOrderChange={(value) => update({ key: "sortOrder", value })}
            activeProjectId={activeProjectId}
            retitleCount={visibleThreadIds.length}
            retitling={retitling}
            onRetitle={() => void retitle(visibleThreadIds)}
            showArchive={showArchive}
            onShowArchiveChange={setShowArchive}
            groups={groups}
            groupFilter={activeGroup}
            onGroupFilterChange={setGroupFilter}
          />

          {pickingProjectFor ? (
            <ProjectPickerDialog
              thread={pickingProjectFor}
              projects={projects}
              onClose={() => setPickingProjectFor(null)}
            />
          ) : null}

          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {showArchive ? (
              <ArchiveList
                scope={scope}
                activeThreadId={activeThreadId}
                onNavigate={onNavigate}
                onRestore={(threadId) => lifecycle.unsettle(threadId)}
                now={now}
              />
            ) : status === "loading" ? null : status === "error" ? (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-foreground"
              >
                Could not load threads.
              </p>
            ) : pinned.length +
                inbox.length +
                snoozed.length +
                settled.length ===
              0 ? (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-foreground"
              >
                {activityFilter === "always-on"
                  ? "No Always on threads"
                  : scope !== null
                    ? "No threads match this filter"
                    : "No threads yet"}
              </p>
            ) : (
              <>
                {pinned.length > 0 ? (
                  <Shelf label="Pinned">
                    {pinned.map((thread, index) => (
                      <ThreadCard
                        key={thread.id}
                        thread={thread}
                        childThreads={
                          childThreads.get(thread.id) ?? NO_CHILD_THREADS
                        }
                        projectName={
                          projectNameById.get(thread.projectId) ?? null
                        }
                        groupName={groupNameFor(thread)}
                        projectId={thread.projectId}
                        usualHost={
                          usualPlaceByProject.get(thread.projectId)?.host ??
                          null
                        }
                        usualBranch={
                          usualPlaceByProject.get(thread.projectId)?.branch ??
                          null
                        }
                        isActive={thread.id === activeThreadId}
                        activeThreadId={activeThreadIdIn(thread.id)}
                        canPark={lifecycle.canPark(thread)}
                        onNavigate={onNavigate}
                        onSettle={lifecycle.settle}
                        onSnooze={lifecycle.snooze}
                        now={now}
                        showHairline={index < pinned.length - 1}
                      />
                    ))}
                  </Shelf>
                ) : null}
                {inbox.length > 0 ? (
                  <Shelf label={pinned.length > 0 ? "Inbox" : null}>
                    {inbox.map((thread, index) => (
                      <ThreadCard
                        key={thread.id}
                        thread={thread}
                        childThreads={
                          childThreads.get(thread.id) ?? NO_CHILD_THREADS
                        }
                        projectName={
                          projectNameById.get(thread.projectId) ?? null
                        }
                        groupName={groupNameFor(thread)}
                        projectId={thread.projectId}
                        usualHost={
                          usualPlaceByProject.get(thread.projectId)?.host ??
                          null
                        }
                        usualBranch={
                          usualPlaceByProject.get(thread.projectId)?.branch ??
                          null
                        }
                        isActive={thread.id === activeThreadId}
                        activeThreadId={activeThreadIdIn(thread.id)}
                        canPark={lifecycle.canPark(thread)}
                        onNavigate={onNavigate}
                        onSettle={lifecycle.settle}
                        onSnooze={lifecycle.snooze}
                        now={now}
                        showHairline={index < inbox.length - 1}
                      />
                    ))}
                  </Shelf>
                ) : null}
                <ParkedShelf
                  label="Snoozed"
                  threads={snoozed}
                  expanded={showSnoozed}
                  onToggle={() =>
                    update({ key: "showSnoozed", value: !showSnoozed })
                  }
                  shelf="snoozed"
                  activeThreadId={activeThreadId}
                  lifecycle={lifecycle}
                  onNavigate={onNavigate}
                />
                <ParkedShelf
                  label="Settled"
                  threads={settled}
                  expanded={showSettled}
                  onToggle={() =>
                    update({ key: "showSettled", value: !showSettled })
                  }
                  shelf="settled"
                  activeThreadId={activeThreadId}
                  lifecycle={lifecycle}
                  onNavigate={onNavigate}
                />
              </>
            )}
          </div>
        </div>
      </PersonalProjectIdContext.Provider>
    </FrozenTitlesContext.Provider>
  );
}

function ParkedShelf({
  label,
  threads,
  expanded,
  onToggle,
  shelf,
  activeThreadId,
  lifecycle,
  onNavigate,
}: {
  label: string;
  threads: readonly PluginSidebarThread[];
  expanded: boolean;
  onToggle: () => void;
  shelf: "snoozed" | "settled";
  activeThreadId: string | null;
  lifecycle: ReturnType<typeof useLifecycle>;
  onNavigate: () => void;
}) {
  if (threads.length === 0) return null;
  const now = Date.now();
  return (
    <section aria-label={label}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="mt-3 flex w-full items-center gap-2 px-2.5 pb-1 text-left"
      >
        <span className="text-2xs font-medium text-sidebar-foreground">
          {expanded ? label : `${label} (${threads.length})`}
        </span>
        <span className="h-px flex-1 bg-sidebar-border" />
        <span className={TRAILING_GLYPH_BOX_CLASS}>
          <Icon
            name="ChevronDown"
            className={cn(
              "size-3 text-sidebar-foreground transition-transform",
              expanded && "rotate-180",
            )}
          />
        </span>
      </button>
      {expanded ? (
        <ul className="flex flex-col gap-px">
          {threads.map((thread) => (
            <SlimRow
              key={thread.id}
              thread={thread}
              isActive={thread.id === activeThreadId}
              shelf={shelf}
              wakeAt={lifecycle.wakeAtFor(thread)}
              now={now}
              onNavigate={onNavigate}
              onRestore={() =>
                shelf === "snoozed"
                  ? lifecycle.unsnooze(thread.id)
                  : lifecycle.unsettle(thread.id)
              }
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Shelf({
  label,
  children,
}: {
  label: string | null;
  children: React.ReactNode;
}) {
  return (
    <section {...(label ? { "aria-label": label } : {})}>
      {label ? (
        <h2 className={cn("flex items-center gap-2 px-2.5 pb-1 pt-3")}>
          <span className="text-2xs font-medium text-sidebar-foreground">
            {label}
          </span>
          <span className="h-px flex-1 bg-sidebar-border" />
        </h2>
      ) : null}
      <ul
        className={cn(
          "flex flex-col",
          "[&>[data-card-row]:has(+[data-card-row]:hover)>[data-card-hairline]]:opacity-0",
          "[&>[data-card-row]:has(+[data-card-row][data-active])>[data-card-hairline]]:opacity-0",
        )}
      >
        {children}
      </ul>
    </section>
  );
}
