import { useEffect, useState, useSyncExternalStore } from "react";
import { useServerConnectionState } from "@/hooks/useServerConnectionState";
import {
  getTrackedPrivateBuildInstall,
  subscribeTrackedPrivateBuildInstall,
} from "../private-build/private-build-install-session";
import { ServerStatusNotice } from "./ServerStatusNotice";

const QUIET_SECONDS = 4;

export function ServerConnectionNotice() {
  const connected = useServerConnectionState() === "connected";
  const updating =
    useSyncExternalStore(
      subscribeTrackedPrivateBuildInstall,
      getTrackedPrivateBuildInstall,
    ) !== null;
  return connected || updating ? null : <LostConnection />;
}

function LostConnection() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        setSeconds((previous) => previous + 1);
      }
    }, 1_000);
    return () => clearInterval(timer);
  }, []);

  if (seconds < QUIET_SECONDS) return null;
  return (
    <ServerStatusNotice>
      {navigator.onLine
        ? "The bb server is not answering. Reconnecting…"
        : "This device is offline. Reconnecting…"}{" "}
      <span className="text-muted-foreground tabular-nums" aria-hidden>
        {seconds}s
      </span>
    </ServerStatusNotice>
  );
}
