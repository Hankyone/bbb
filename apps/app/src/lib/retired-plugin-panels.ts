const RETIRED_PLUGIN_PANELS: ReadonlySet<string> = new Set([
  "bb-recap/triage",
  "config-sync/config-sync",
]);

export function isRetiredPluginPanel(panel: {
  pluginId: string;
  panelPath: string;
}): boolean {
  return RETIRED_PLUGIN_PANELS.has(`${panel.pluginId}/${panel.panelPath}`);
}
