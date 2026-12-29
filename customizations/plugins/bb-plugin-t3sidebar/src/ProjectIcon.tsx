import { useEffect, useState, useSyncExternalStore } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { t3sidebarRpcContract } from "./contract";
import { batchProjectIcon, projectIconQueue } from "./projectIconQueue";

export function ProjectIcon({
  projectId,
  projectPath,
  projectName,
  className = "size-3.5 shrink-0 rounded-xs object-contain",
}: {
  projectId?: string | null;
  projectPath?: string | null;
  projectName?: string | null;
  className?: string;
}) {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const revision = useSyncExternalStore(
    projectIconQueue.subscribe,
    projectIconQueue.getRevision,
  );
  const cacheKey = projectId
    ? `id:${projectId}`
    : projectPath
      ? `path:${projectPath}`
      : "";
  const [loaded, setLoaded] = useState<{
    key: string;
    dataUri: string | null;
  } | null>(null);
  const dataUri = !cacheKey
    ? null
    : loaded?.key === cacheKey
      ? loaded.dataUri
      : projectIconQueue.peek(cacheKey);

  useEffect(() => {
    if (!cacheKey) return;
    let isMounted = true;
    void projectIconQueue
      .load(cacheKey, async () => {
        if (projectId && !projectPath) {
          return batchProjectIcon(
            projectId,
            async (projectIds) =>
              (await rpc.call("getProjectIcons", { projectIds })).icons,
          );
        }
        const result = await rpc.call("getProjectIcon", {
          ...(projectId ? { projectId } : {}),
          ...(projectPath ? { projectPath } : {}),
        });
        return result?.dataUri ?? null;
      })
      .then((uri) => {
        if (isMounted) setLoaded({ key: cacheKey, dataUri: uri });
      });

    return () => {
      isMounted = false;
    };
  }, [cacheKey, projectId, projectPath, rpc, revision]);

  if (dataUri) {
    return (
      <img
        src={dataUri}
        alt={projectName ?? "Project icon"}
        className={className}
        onError={() => setLoaded({ key: cacheKey, dataUri: null })}
        data-t3-project-icon=""
        data-t3-project-id={projectId ?? undefined}
      />
    );
  }

  if (dataUri === undefined) {
    return <span aria-hidden className={className} />;
  }

  const initial = projectName?.trim().slice(0, 1).toUpperCase();
  if (initial) {
    return (
      <span
        aria-hidden
        className="flex size-3.5 shrink-0 items-center justify-center rounded-xs bg-sidebar font-mono text-[9px] font-bold text-sidebar-foreground uppercase"
      >
        {initial}
      </span>
    );
  }

  return null;
}
