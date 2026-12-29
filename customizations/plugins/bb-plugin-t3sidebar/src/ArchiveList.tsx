import { useEffect, useMemo, useRef } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { SlimRow } from "./SlimRow";

function archivedNewestFirst(
  threads: readonly PluginSidebarThread[],
): PluginSidebarThread[] {
  return threads
    .filter((thread) => thread.isArchived && !thread.isHidden)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
}

export function ArchiveList({
  scope,
  activeThreadId,
  onNavigate,
  onRestore,
  now,
}: {
  scope: string | null;
  activeThreadId: string | null;
  onNavigate: () => void;
  onRestore: (threadId: string) => void;
  now: number;
}) {
  const { threads, experimental_archived: archive } = useSidebarThreads({
    experimental_lifecycles: ["archived"],
    ...(scope === null ? {} : { experimental_archivedProjectId: scope }),
  });
  const rows = useMemo(() => archivedNewestFirst(threads), [threads]);
  const sentinel = useRef<HTMLLIElement>(null);
  const canLoadMore =
    archive !== null &&
    archive.hasNextPage &&
    !archive.isFetchingNextPage &&
    !archive.isFetchNextPageError;
  useEffect(() => {
    const target = sentinel.current;
    if (!target || !canLoadMore || archive === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void archive.fetchNextPage();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [archive, canLoadMore]);

  const status =
    archive === null || archive.status === "loading"
      ? "Loading archive…"
      : archive.status === "error"
        ? "Could not load the archive."
        : rows.length === 0
          ? "Nothing archived here"
          : null;

  return (
    <section aria-label="Archived">
      {status !== null && rows.length === 0 && !archive?.hasNextPage ? (
        <p
          role="status"
          className="px-2 py-6 text-center text-xs text-sidebar-foreground"
        >
          {status}
        </p>
      ) : (
        <ul className="flex flex-col gap-px pt-1">
          {rows.map((thread) => (
            <SlimRow
              key={thread.id}
              thread={thread}
              isActive={thread.id === activeThreadId}
              shelf="archived"
              wakeAt={null}
              now={now}
              onNavigate={onNavigate}
              onRestore={() => onRestore(thread.id)}
            />
          ))}
          {archive?.hasNextPage ? (
            <li
              ref={sentinel}
              className="list-none px-2 py-2 text-center text-2xs text-sidebar-foreground"
            >
              {archive.isFetchNextPageError ? (
                <button
                  type="button"
                  className="hover:underline"
                  onClick={() => void archive.fetchNextPage()}
                >
                  Couldn't load more. Retry
                </button>
              ) : (
                "Loading more…"
              )}
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}
