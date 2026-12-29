import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const activityFilterSchema = z.enum(["all", "always-on"]);
export type ActivityFilter = z.infer<typeof activityFilterSchema>;

export const sortOrderSchema = z.enum(["newest", "active", "needs"]);
export type SortOrder = z.infer<typeof sortOrderSchema>;

export const sidebarPreferencesSchema = z.object({
  revision: z.number().int().nonnegative(),
  activityFilter: activityFilterSchema.catch("all"),
  sortOrder: sortOrderSchema.default("newest").catch("active"),
  showSnoozed: z.boolean(),
  showSettled: z.boolean(),
  expandedThreadIds: z.array(z.string()).max(10_000),
  shelvedProjectIds: z.array(z.string()).max(10_000).default([]),
});

export type SidebarPreferences = z.infer<typeof sidebarPreferencesSchema>;

export const defaultSidebarPreferences: SidebarPreferences = {
  revision: 0,
  activityFilter: "all",
  sortOrder: "newest",
  showSnoozed: false,
  showSettled: false,
  expandedThreadIds: [],
  shelvedProjectIds: [],
};

export const sidebarPreferenceChangeSchema = z.discriminatedUnion("key", [
  z
    .object({ key: z.literal("activityFilter"), value: activityFilterSchema })
    .strict(),
  z.object({ key: z.literal("sortOrder"), value: sortOrderSchema }).strict(),
  z.object({ key: z.literal("showSnoozed"), value: z.boolean() }).strict(),
  z.object({ key: z.literal("showSettled"), value: z.boolean() }).strict(),
  z
    .object({
      key: z.literal("threadExpanded"),
      threadId: z.string().min(1),
      value: z.boolean(),
    })
    .strict(),
  z
    .object({
      key: z.literal("projectShelved"),
      projectId: z.string().min(1),
      value: z.boolean(),
    })
    .strict(),
]);

export type SidebarPreferenceChange = z.infer<
  typeof sidebarPreferenceChangeSchema
>;
export const PREFERENCES_CHANNEL = "sidebar-preferences";

export function applySidebarPreferenceChange(
  current: SidebarPreferences,
  change: SidebarPreferenceChange,
): SidebarPreferences {
  const next = { ...current, revision: current.revision + 1 };
  if (change.key === "threadExpanded") {
    const expanded = new Set(current.expandedThreadIds);
    if (change.value) expanded.add(change.threadId);
    else expanded.delete(change.threadId);
    next.expandedThreadIds = [...expanded];
  } else if (change.key === "projectShelved") {
    const shelved = new Set(current.shelvedProjectIds);
    if (change.value) shelved.add(change.projectId);
    else shelved.delete(change.projectId);
    next.shelvedProjectIds = [...shelved];
  } else if (change.key === "activityFilter") {
    next.activityFilter = change.value;
  } else if (change.key === "sortOrder") {
    next.sortOrder = change.value;
  } else {
    next[change.key] = change.value;
  }
  return next;
}

export function createSidebarPreferences(
  db: ReturnType<BbPluginApi["storage"]["database"]>,
) {
  const read = (): SidebarPreferences => {
    const row = db
      .prepare("SELECT value FROM sidebar_preferences WHERE id = 'current'")
      .get();
    if (!row) return defaultSidebarPreferences;
    const { value } = z.object({ value: z.string() }).parse(row);
    return sidebarPreferencesSchema.parse(JSON.parse(value));
  };
  const update = (change: SidebarPreferenceChange): SidebarPreferences => {
    const next = applySidebarPreferenceChange(read(), change);
    sidebarPreferencesSchema.parse(next);
    db.prepare(
      "INSERT INTO sidebar_preferences (id, value) VALUES ('current', ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value",
    ).run(JSON.stringify(next));
    return next;
  };
  return { read, update };
}
