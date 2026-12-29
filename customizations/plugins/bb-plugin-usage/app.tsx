import { definePluginApp, useRealtime, useSettings } from "@get-bb/plugin-sdk/app";
import { ROUTING_CHANNEL, USAGE_CHANNEL, type UsageSnapshot } from "./lib/contract";
import { mountUsagePopover, USAGE_ROUTING_EVENT, USAGE_SNAPSHOT_EVENT, USAGE_TOGGLE_EVENT } from "./src/usagePopover";
import "./app.css";

function UsageRealtimeBridge() {
  useRealtime(USAGE_CHANNEL, (payload) => {
    if (!payload || typeof payload !== "object" || !Array.isArray((payload as UsageSnapshot).rows)) return;
    window.dispatchEvent(new CustomEvent(USAGE_SNAPSHOT_EVENT, { detail: payload }));
  });
  useRealtime(ROUTING_CHANNEL, (payload) => {
    window.dispatchEvent(new CustomEvent(USAGE_ROUTING_EVENT, { detail: payload }));
  });
  return null;
}

function UsageSettings() {
  const { values, isLoading } = useSettings();
  if (isLoading) {
    return (
      <div className="usage-settings-copy">
        Loading settings…
      </div>
    );
  }
  return (
    <div className="usage-settings-copy">
      <p>Bars show remaining allowance. “Resets in” is the quota countdown; hover a provider for its last update time. Refresh runs on the interval above or from the popup. Failed requests can show a stale reading for up to 30 minutes, only while its quota window is still current.</p>
      <p>Only services you have signed in to appear. One that stops working after it has reported usage stays listed, so you notice; turn it off above to remove it.</p>
      <p>Cursor’s Free plan shows “No subscription.” Set Claude subscription to “No subscription” when you have canceled; Auto-detect distinguishes signed-out accounts from known plans.</p>
      <div className="usage-callout">
        <strong>Cursor source</strong>
        <span>{String(values?.cursorCopy ?? "Cursor IDE CLI — not Pi cursor")}</span>
        <small>bb’s usageLimits source invokes <code>cursor-agent</code>. It does not measure <code>pi-cursor-provider</code>.</small>
      </div>
      <p>xAI uses the most recently valid Pi or Grok login. Grok refreshes its own login; Pi token refreshes are saved under Pi’s credential lock. Antigravity reads Pi’s login. Missing quota percentages display as unavailable. Devin uses the Devin CLI login (<code>devin auth login</code>). OpenHands shows Cloud credits left, read with the LLM key in Pi’s <code>openhands</code> provider. Azure shows sponsorship credits left on the bb server machine’s <code>az login</code> subscription.</p>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "usage-realtime",
    component: UsageRealtimeBridge,
  });
  app.contentScripts.register({
    id: "usage-popover",
    mount({ pluginId, signal }) {
      return mountUsagePopover({ pluginId, signal });
    },
  });
  app.slots.sidebarFooterAction({
    id: "usage",
    title: "Usage",
    icon: "Zap",
    run() {
      window.dispatchEvent(new CustomEvent(USAGE_TOGGLE_EVENT));
    },
  });
  app.slots.settingsSection({
    id: "usage-settings",
    title: "Usage sources",
    description: "Refresh cadence, provider visibility, and source boundaries.",
    component: UsageSettings,
  });
});
