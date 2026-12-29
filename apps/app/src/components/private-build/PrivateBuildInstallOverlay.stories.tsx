import {
  PrivateBuildInstallOverlayView,
  type PrivateBuildInstallOverlayViewProps,
} from "./PrivateBuildInstallOverlay";

export default {
  title: "overlays/Private Build Install",
};

const BASE: PrivateBuildInstallOverlayViewProps = {
  version: "0.46.0",
  phase: "stopping",
  reachable: true,
  silentSeconds: 0,
  failureMessage: null,
  overdue: false,
  reloading: false,
  onReload: () => {},
};

export const Preparing = () => (
  <PrivateBuildInstallOverlayView {...BASE} phase="starting" />
);

export const Restarting = () => (
  <PrivateBuildInstallOverlayView
    {...BASE}
    phase="restarting"
    reachable={false}
    silentSeconds={4}
  />
);

export const StartingPlugins = () => (
  <PrivateBuildInstallOverlayView {...BASE} phase="plugins" />
);

export const Overdue = () => (
  <PrivateBuildInstallOverlayView {...BASE} phase="plugins" overdue />
);

export const Failed = () => (
  <PrivateBuildInstallOverlayView
    {...BASE}
    phase="failed"
    failureMessage="Private plugins that ran before the install are not running: t3sidebar. bb is running the previous version again."
  />
);
