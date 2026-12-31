import { useState } from "react";
import type {
  PluginSidebarProject,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk";
import { Dialog, DialogContent, DialogTitle } from "@bb/shared-ui/dialog";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@bb/shared-ui/command";
import { ProjectIcon } from "./ProjectIcon";
import { useMoveToProject } from "./moveToProject";

export function ProjectPickerDialog({
  thread,
  projects,
  onClose,
}: {
  thread: PluginSidebarThread;
  projects: readonly PluginSidebarProject[];
  onClose: () => void;
}) {
  const moveToProject = useMoveToProject();
  const [pending, setPending] = useState(false);
  const move = async (project: PluginSidebarProject) => {
    setPending(true);
    const moved = await moveToProject(thread, project);
    setPending(false);
    if (moved) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Move to project</DialogTitle>
        <Command>
          <CommandInput
            placeholder="Search projects…"
            aria-label="Search projects"
          />
          <CommandList>
            <CommandEmpty>No matching projects.</CommandEmpty>
            {projects
              .filter((project) => project.id !== thread.projectId)
              .map((project) => (
                <CommandItem
                  key={project.id}
                  value={project.id}
                  keywords={[project.name]}
                  disabled={pending}
                  onSelect={() => void move(project)}
                >
                  <ProjectIcon
                    projectId={project.id}
                    projectName={project.name}
                    className="size-4 shrink-0 rounded-xs object-contain"
                  />
                  <span className="min-w-0 truncate">{project.name}</span>
                </CommandItem>
              ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
