import { toast } from "sonner";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { ThreadInbox } from "./src/ThreadInbox";
import { ProjectChip } from "./src/ProjectChip";
import { ScopedProjectSeed } from "./src/ScopedProjectSeed";
import { mountProjectPickerIcons } from "./src/projectPickerIcons";
import { mountFooterToggle } from "./src/pinFooterToggle";
import { toggleSidebarProvider } from "./src/toggleSidebar";
import { mountCopyThreadReference } from "./src/copyThreadReference";
import { mountAdaptiveProjectIconContrast } from "./src/adaptiveProjectIconContrast";
import type { LegacyThreadHeaderActionSlot } from "./src/legacyThreadHeaderAction";

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "project-picker-icons",
    mount({ pluginId, signal }) {
      return mountProjectPickerIcons({ pluginId, signal });
    },
  });
  app.contentScripts.register({
    id: "adaptive-project-icon-contrast",
    mount({ signal }) {
      return mountAdaptiveProjectIconContrast({ signal });
    },
  });
  app.contentScripts.register({
    id: "pin-footer-toggle",
    mount({ signal }) {
      return mountFooterToggle({ signal });
    },
  });
  app.contentScripts.register({
    id: "copy-thread-reference",
    mount({ pluginId, signal }) {
      return mountCopyThreadReference({ pluginId, signal });
    },
  });
  app.slots.sidebarFooterAction({
    id: "toggle-sidebar",
    title: "Switch sidebar view",
    icon: "Columns2",
    run() {
      void toggleSidebarProvider().catch((error: Error) =>
        toast.error(error.message),
      );
    },
  });
  app.slots.experimental_threadList({
    id: "inbox",
    title: "T3 Sidebar",
    description: "One flat list of cards, newest first, that never re-orders.",
    component: ThreadInbox,
  });

  const legacySlots = app.slots as typeof app.slots &
    LegacyThreadHeaderActionSlot;

  legacySlots.experimental_threadHeaderAction({
    id: "project",
    title: "Thread project",
    component: ProjectChip,
  });

  app.composer.customize({
    id: "scoped-project-seed",
    scopes: ["new-thread"],
    actions: [{ id: "scoped-project-seed", component: ScopedProjectSeed }],
  });
});
