import { experimental_useSidebarThreads as useSidebarThreads } from "@get-bb/plugin-sdk/app";
import type { LegacyThreadHeaderActionProps } from "./legacyThreadHeaderAction";
import { ProjectIcon } from "./ProjectIcon";

export function ProjectChip({ projectId }: LegacyThreadHeaderActionProps) {
  const { projects } = useSidebarThreads();
  const project = projects.find((entry) => entry.id === projectId);

  return (
    <span
      role="img"
      data-t3-project-chip=""
      data-t3-project-id={projectId}
      aria-label={project ? `Project: ${project.name}` : "Project"}
      title={project?.name}
      className="sr-only"
    >
      <ProjectIcon
        projectId={projectId}
        projectName={project?.name ?? null}
        className="size-4.5 shrink-0 rounded-xs object-contain"
      />
    </span>
  );
}
