import { useEffect } from "react";
import {
  definePluginApp,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import {
  LAST_TOKEN_KEY,
  REFRESH_CHANNEL,
  shouldReloadWindow,
  tokenFromPayload,
} from "./lib/refresh";

function reloadFor(token: string | null) {
  const last = sessionStorage.getItem(LAST_TOKEN_KEY);
  if (!shouldReloadWindow(token, last)) return;
  sessionStorage.setItem(LAST_TOKEN_KEY, token);
  window.location.reload();
}

function RefreshListener() {
  const rpc = useRpc();
  const connection = useRealtimeConnectionState();

  useRealtime(REFRESH_CHANNEL, (payload) => {
    reloadFor(tokenFromPayload(payload));
  });

  useEffect(() => {
    if (connection !== "connected") return;
    let cancelled = false;
    rpc
      .call("peek", {})
      .then((result) => {
        if (!cancelled) reloadFor(tokenFromPayload(result));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [connection, rpc]);

  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "app-refresh-listener",
    component: RefreshListener,
  });
});
