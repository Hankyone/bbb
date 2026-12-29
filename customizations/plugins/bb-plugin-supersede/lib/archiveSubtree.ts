export type ArchiveRow = {
  id: string;
  parentThreadId: string | null;
  archivedAt: number | null;
};

export function unarchivedDescendantIds(
  threads: readonly ArchiveRow[],
  parentId: string,
): string[] {
  const byParent = new Map<string, ArchiveRow[]>();
  for (const thread of threads) {
    if (!thread.parentThreadId) continue;
    const siblings = byParent.get(thread.parentThreadId) ?? [];
    siblings.push(thread);
    byParent.set(thread.parentThreadId, siblings);
  }

  const out: string[] = [];
  const seen = new Set<string>([parentId]);
  const stack = [...(byParent.get(parentId) ?? [])];
  while (stack.length > 0) {
    const row = stack.pop()!;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.archivedAt == null) out.push(row.id);
    stack.push(...(byParent.get(row.id) ?? []));
  }
  return out;
}
