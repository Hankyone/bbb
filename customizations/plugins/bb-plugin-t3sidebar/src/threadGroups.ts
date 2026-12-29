import { createContext } from "react";
import type {
  PluginSidebarSection,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk";

export const PersonalProjectIdContext = createContext<string | null>(null);

export const UNGROUPED = "ungrouped";

export type GroupFilter = string | typeof UNGROUPED | null;

export interface GroupChip {
  id: string;
  name: string;
  count: number;
}

export function groupChips(
  threads: readonly PluginSidebarThread[],
  sections: readonly PluginSidebarSection[],
  personalProjectId: string,
): { groups: GroupChip[]; ungrouped: number; total: number } {
  const counts = new Map<string, number>();
  let ungrouped = 0;
  let total = 0;
  for (const thread of threads) {
    if (thread.projectId !== personalProjectId) continue;
    total += 1;
    if (thread.sectionId === null) ungrouped += 1;
    else counts.set(thread.sectionId, (counts.get(thread.sectionId) ?? 0) + 1);
  }
  const groups = sections.flatMap((section) => {
    const count = counts.get(section.id) ?? 0;
    return count > 0 ? [{ id: section.id, name: section.name, count }] : [];
  });
  return { groups, ungrouped, total };
}

export function effectiveGroupFilter(
  filter: GroupFilter,
  groups: readonly GroupChip[],
  ungrouped: number,
): GroupFilter {
  if (filter === null) return null;
  if (filter === UNGROUPED) return ungrouped > 0 ? UNGROUPED : null;
  return groups.some((group) => group.id === filter) ? filter : null;
}

export function inGroup(
  thread: PluginSidebarThread,
  filter: GroupFilter,
): boolean {
  if (filter === null) return true;
  if (filter === UNGROUPED) return thread.sectionId === null;
  return thread.sectionId === filter;
}
