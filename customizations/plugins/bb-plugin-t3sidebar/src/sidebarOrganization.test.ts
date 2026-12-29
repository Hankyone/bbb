import { describe, expect, it } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { withoutShelvedProjects } from "./threadActivity";
import {
  applySidebarPreferenceChange,
  defaultSidebarPreferences,
  sidebarPreferencesSchema,
} from "./preferences";
import {
  UNGROUPED,
  effectiveGroupFilter,
  groupChips,
  inGroup,
} from "./threadGroups";

function thread(
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id: "thr_1",
    projectId: "proj_1",
    title: "A thread",
    titleFallback: null,
    displayTitle: "A thread",
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    pinnedAt: null,
    pinSortKey: null,
    archivedAt: null,
    href: "/projects/proj_1/threads/thr_1",
    isHidden: false,
    parentThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    isArchived: false,
    environment: null,
    host: null,
    experimental_workEnvironmentIds: [],
    createdAt: 100,
    updatedAt: 100,
    lastReadAt: 100,
    latestAttentionAt: 100,
    experimental_statusChangedAt: 100,
    ...overrides,
  };
}

describe("withoutShelvedProjects", () => {
  const shelved = new Set(["proj_2"]);
  const threads = [
    thread({ id: "kept", projectId: "proj_1" }),
    thread({ id: "quiet", projectId: "proj_2" }),
    thread({ id: "done", projectId: "proj_2", indicator: "unread-success" }),
    thread({ id: "asking", projectId: "proj_2", hasPendingInteraction: true }),
  ];

  it("hides quiet threads of put-away projects from the unscoped inbox", () => {
    expect(
      withoutShelvedProjects(threads, shelved, null).map((t) => t.id),
    ).toEqual(["kept", "done", "asking"]);
  });

  it("shows every thread once a project is selected", () => {
    expect(withoutShelvedProjects(threads, shelved, "proj_2")).toHaveLength(4);
  });
});

describe("projectShelved preference", () => {
  it("puts projects away and brings them back without duplicates", () => {
    const away = applySidebarPreferenceChange(
      applySidebarPreferenceChange(defaultSidebarPreferences, {
        key: "projectShelved",
        projectId: "proj_2",
        value: true,
      }),
      { key: "projectShelved", projectId: "proj_2", value: true },
    );
    expect(away.shelvedProjectIds).toEqual(["proj_2"]);
    const back = applySidebarPreferenceChange(away, {
      key: "projectShelved",
      projectId: "proj_2",
      value: false,
    });
    expect(back.shelvedProjectIds).toEqual([]);
  });

  it("reads preferences saved before put-away existed", () => {
    const { shelvedProjectIds: _ignored, ...saved } = defaultSidebarPreferences;
    expect(sidebarPreferencesSchema.parse(saved).shelvedProjectIds).toEqual([]);
  });
});

describe("Personal groups", () => {
  const sections = [
    { id: "sec_research", name: "Research", createdAt: 1, updatedAt: 1 },
    { id: "sec_empty", name: "Empty", createdAt: 1, updatedAt: 1 },
    { id: "sec_errands", name: "Errands", createdAt: 1, updatedAt: 1 },
  ];
  const threads = [
    thread({ id: "a", projectId: "proj_personal", sectionId: "sec_research" }),
    thread({ id: "b", projectId: "proj_personal", sectionId: "sec_research" }),
    thread({ id: "c", projectId: "proj_personal", sectionId: "sec_errands" }),
    thread({ id: "d", projectId: "proj_personal", sectionId: null }),
    thread({ id: "e", projectId: "proj_1", sectionId: "sec_errands" }),
  ];

  it("counts Personal threads per group in section order and skips empty groups", () => {
    expect(groupChips(threads, sections, "proj_personal")).toEqual({
      groups: [
        { id: "sec_research", name: "Research", count: 2 },
        { id: "sec_errands", name: "Errands", count: 1 },
      ],
      ungrouped: 1,
      total: 4,
    });
  });

  it("falls back to All when the chosen group has emptied", () => {
    const { groups, ungrouped } = groupChips(
      threads,
      sections,
      "proj_personal",
    );
    expect(effectiveGroupFilter("sec_research", groups, ungrouped)).toBe(
      "sec_research",
    );
    expect(effectiveGroupFilter("sec_empty", groups, ungrouped)).toBeNull();
    expect(effectiveGroupFilter(UNGROUPED, groups, 0)).toBeNull();
  });

  it("matches threads to the chosen group or to no group", () => {
    expect(
      threads.filter((t) => inGroup(t, UNGROUPED)).map((t) => t.id),
    ).toEqual(["d"]);
    expect(
      threads.filter((t) => inGroup(t, "sec_errands")).map((t) => t.id),
    ).toEqual(["c", "e"]);
    expect(threads.filter((t) => inGroup(t, null))).toHaveLength(5);
  });
});
