import { useScreenPainted } from "@/hooks/useScreenPainted";
import { defineSplit } from "@/lib/define-split";
import type { SidebarUpdatesMenuProps } from "./SidebarUpdatesMenu";

const SidebarUpdatesMenu = defineSplit<SidebarUpdatesMenuProps>({
  id: "sidebar-updates-menu",
  load: () =>
    import("./SidebarUpdatesMenu").then((module) => module.SidebarUpdatesMenu),
  loading: () => null,
  tier: "preload",
  suspends: false,
});

export function LazySidebarUpdatesMenu(props: SidebarUpdatesMenuProps) {
  return useScreenPainted() ? <SidebarUpdatesMenu {...props} /> : null;
}
