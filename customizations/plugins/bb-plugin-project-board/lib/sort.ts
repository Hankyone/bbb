import type { ProjectCard } from "./contract";

export function sortCards(cards: readonly ProjectCard[]): ProjectCard[] {
  return [...cards].sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    if (a.kind !== b.kind) return a.kind === "personal" ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}
