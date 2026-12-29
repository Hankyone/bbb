import { useState, type ReactNode } from "react";
import {
  useBbNavigate,
  type PluginSidebarProject,
} from "@get-bb/plugin-sdk/app";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@bb/shared-ui/context-menu";
import { ProjectIconDialog } from "./ProjectIconDialog";

export function ProjectContextMenu({
  project,
  selected,
  shelved,
  onShelvedChange,
  onScopeChange,
  onOpenChange,
  children,
}: {
  project: PluginSidebarProject;
  selected: boolean;
  shelved: boolean;
  onShelvedChange: (shelved: boolean) => void;
  onScopeChange: (projectId: string | null) => void;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const navigate = useBbNavigate();
  const setShelved = (next: boolean) => {
    if (next && selected) onScopeChange(null);
    onShelvedChange(next);
  };
  const [iconOpen, setIconOpen] = useState(false);
  return (
    <>
      <ContextMenu modal={false} onOpenChange={onOpenChange}>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent
          aria-label={`${project.name} actions`}
          onClick={(event) => event.stopPropagation()}
          onPointerUpCapture={(event) => {
            if (event.button !== 0) event.preventDefault();
          }}
        >
          <ContextMenuItem
            onSelect={() =>
              navigate.toCompose({
                projectId: project.id,
                focusPrompt: true,
              })
            }
          >
            New thread
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setIconOpen(true)}>
            Set icon…
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setShelved(!shelved)}>
            {shelved ? "Bring back" : "Put away in Others"}
          </ContextMenuItem>
          {!project.isPersonal ? (
            <ContextMenuItem asChild>
              <a href={`/settings/projects/${encodeURIComponent(project.id)}`}>
                Project settings
              </a>
            </ContextMenuItem>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() => onScopeChange(selected ? null : project.id)}
          >
            {selected ? "Clear project filter" : "Filter to this project"}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <ProjectIconDialog
        project={project}
        open={iconOpen}
        onOpenChange={setIconOpen}
      />
    </>
  );
}
