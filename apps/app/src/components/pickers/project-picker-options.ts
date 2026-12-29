import type { ProjectSelectorOption } from "./ProjectSelector";

interface PickerProject extends ProjectSelectorOption {
  hidden: boolean;
}

export function projectPickerOptions(
  projects: readonly PickerProject[],
  selectedProjectId: string,
): ProjectSelectorOption[] {
  return projects
    .filter((project) => !project.hidden || project.id === selectedProjectId)
    .map(({ id, name }) => ({ id, name }));
}
