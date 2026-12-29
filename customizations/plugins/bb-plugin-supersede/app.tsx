import {
  definePluginApp,
  experimental_usePluginId as usePluginId,
  useComposer,
  useRealtime,
  useRpc,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import { supersedeRpcContract } from "./lib/contract";
import { CHILD_MENTION_PROVIDER, stripChildMention } from "./lib/mention";
import {
  clearSessionPending,
  consumeFreshAttach,
  peekFreshAttach,
  MENTIONED_STORAGE_KEY,
  readSessionPending,
  SUPERSEDE_CHANNEL,
  type PendingAttach,
} from "./lib/pending";

function removePendingChip(
  composer: PluginComposerApi,
  pluginId: string,
  pending?: PendingAttach | null,
): void {
  if (!pending?.threadId && !pending?.title) return;
  composer.replace((current) =>
    stripChildMention(current, pluginId, pending.threadId, pending.title),
  );
}

function SupersedeBanner() {
  const composer = useComposer();
  const pluginId = usePluginId();
  const scopeKind = composer.scope.kind;
  const rpc = useRpc<typeof supersedeRpcContract>();
  const [pending, setPending] = useState<PendingAttach | null>(null);
  const pendingRef = useRef<PendingAttach | null>(null);
  pendingRef.current = pending;

  useRealtime(SUPERSEDE_CHANNEL, (payload) => {
    const next = payload as { pending?: PendingAttach | null };
    if (!next.pending) {
      removePendingChip(composer, pluginId, pendingRef.current);
      clearSessionPending();
    }
    setPending(next.pending ?? null);
  });

  useEffect(() => {
    if (scopeKind !== "new-thread") {
      setPending(null);
      return;
    }
    let cancelled = false;
    const local = readSessionPending();
    const fresh = peekFreshAttach();
    void rpc.call("status", {}).then(async (result) => {
      if (cancelled) return;
      if (result.pending) {
        consumeFreshAttach();
        setPending(result.pending);
        return;
      }
      if (fresh && local) {
        await rpc.call("attach", {
          threadId: local.threadId,
          title: local.title,
          projectId: local.projectId,
        });
        if (cancelled) return;
        consumeFreshAttach();
        const after = await rpc.call("status", {});
        if (cancelled) return;
        if (after.pending) {
          setPending(after.pending);
          if (!sessionStorage.getItem(MENTIONED_STORAGE_KEY)) {
            composer.insert(
              [
                composer.text.length === 0 || /\s$/.test(composer.text)
                  ? ""
                  : " ",
                {
                  provider: CHILD_MENTION_PROVIDER,
                  id: local.threadId,
                  label: local.title,
                },
                " ",
              ],
              { at: "end" },
            );
            composer.focus();
            sessionStorage.setItem(MENTIONED_STORAGE_KEY, "1");
          }
          return;
        }
      }
      removePendingChip(composer, pluginId, local);
      clearSessionPending();
      setPending(null);
    });
    return () => {
      cancelled = true;
    };
  }, [composer, pluginId, rpc, scopeKind]);

  if (scopeKind !== "new-thread" || !pending) return null;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: "8px 10px",
        fontSize: 13,
      }}
    >
      <span>
        Taking <strong>{pending.title}</strong> as a child of this new thread
      </span>
      <button
        type="button"
        onClick={() => {
          removePendingChip(composer, pluginId, pending);
          clearSessionPending();
          setPending(null);
          void rpc.call("cancel", {});
        }}
      >
        Cancel
      </button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "supersede",
    scopes: ["new-thread"],
    banners: [{ id: "supersede-banner", component: SupersedeBanner }],
  });
});
