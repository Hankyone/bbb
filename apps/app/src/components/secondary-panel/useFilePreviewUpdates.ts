import { useEffect, useRef, useState, type RefObject } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { FilePreview } from "@bb/client-core";
import { getDiffShadowRoots } from "@bb/shared-ui/git-diff/patch-text";
import { appToast } from "@/components/ui/app-toast";
import {
  useFileVersion,
  type WatchedFile,
} from "@/hooks/queries/file-version-query";
import { asHttpError } from "@/lib/http-error";
import {
  buildVersionedFileUrl,
  readFileVersion,
} from "@/lib/file-preview-requests";
import { serverRequestUrl } from "@/lib/direct-link-base-url";
import { requireCompletePdf } from "./pdf-source";
import { useShownOutsideHiddenTab } from "./tab-visibility";

const SELF_UPDATE_MAX_CHARS = 1_000_000;
const TEXT_SETTLE_LIMIT_MS = 10_000;
const TARGET_LINE_ATTRIBUTE = "data-bb-source-code-target-line";

export type FilePreviewStatus = "current" | "changed" | "deleted";

export interface FilePreviewUpdates {
  contentUrl: string | null;
  isRefreshing: boolean;
  refresh: () => void;
  reloadCount: number;
  rootRef: RefObject<HTMLDivElement | null>;
  status: FilePreviewStatus;
}

interface UseFilePreviewUpdatesArgs {
  isHtmlPreview: boolean;
  isPanelOpen: boolean;
  query: UseQueryResult<FilePreview>;
  watchedFile: WatchedFile | null;
}

export function hasSelectionWithin(root: HTMLElement | null): boolean {
  if (root === null) return false;
  const selection = document.getSelection();
  if (
    selection !== null &&
    selection.rangeCount > 0 &&
    !selection.isCollapsed &&
    selection.getRangeAt(0).intersectsNode(root)
  ) {
    return true;
  }
  return getDiffShadowRoots(root).some(
    (shadowRoot) =>
      shadowRoot.querySelector(
        `[data-selected-line]:not([${TARGET_LINE_ATTRIBUTE}])`,
      ) !== null,
  );
}

async function requireLoadableMedia(
  kind: "image" | "video",
  url: string,
): Promise<void> {
  const element =
    kind === "image" ? new Image() : document.createElement("video");
  await new Promise<void>((resolve, reject) => {
    element.addEventListener(
      kind === "image" ? "load" : "loadedmetadata",
      () => resolve(),
      { once: true },
    );
    element.addEventListener(
      "error",
      () => reject(new Error("The file could not be shown")),
      { once: true },
    );
    element.src = serverRequestUrl(url);
  });
}

async function requireLoadableVersion(
  preview: FilePreview,
  shownVersion: string | null | undefined,
): Promise<void> {
  if (
    preview.kind !== "image" &&
    preview.kind !== "video" &&
    preview.kind !== "pdf"
  ) {
    return;
  }
  const { version } = await readFileVersion(preview.url);
  if (version === null || version === shownVersion) return;
  const url = buildVersionedFileUrl(preview.url, version);
  if (preview.kind === "pdf") await requireCompletePdf(url);
  else await requireLoadableMedia(preview.kind, url);
}

async function loadLatest({
  query,
  shownVersion,
  watchedFile,
}: {
  query: UseQueryResult<FilePreview>;
  shownVersion: string | null | undefined;
  watchedFile: WatchedFile | null;
}): Promise<"changed" | "failed" | "unchanged"> {
  try {
    if (watchedFile !== null && query.data !== undefined) {
      await requireLoadableVersion(query.data, shownVersion);
    }
    const { data, error } = await query.refetch();
    if (error !== null) {
      if (asHttpError(error)?.status === 404) return "changed";
      throw error;
    }
    return data?.version === shownVersion ? "unchanged" : "changed";
  } catch {
    appToast.error("Couldn't load the new version", {
      description: "The file may still be saving. Try again in a moment.",
    });
    return "failed";
  }
}

function updatesByItself(
  preview: FilePreview | undefined,
  isHtmlPreview: boolean,
): boolean {
  if (preview === undefined) return false;
  if (preview.kind === "unsupported") return true;
  return (
    preview.kind === "text" &&
    !isHtmlPreview &&
    preview.content.length <= SELF_UPDATE_MAX_CHARS
  );
}

export function useFilePreviewUpdates({
  isHtmlPreview,
  isPanelOpen,
  query,
  watchedFile,
}: UseFilePreviewUpdatesArgs): FilePreviewUpdates {
  const { data: preview, refetch } = query;
  const isShown = useShownOutsideHiddenTab();
  const rootRef = useRef<HTMLDivElement>(null);
  const attemptedVersion = useRef<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [heldVersion, setHeldVersion] = useState<string | null>(null);
  const [first, setFirst] = useState<{ url: string; version?: string }>();
  const [baseline, setBaseline] = useState<{ url: string; version: string }>();
  if (preview !== undefined && first?.url !== preview.url) {
    setFirst({ url: preview.url, version: preview.version });
  }

  const isMissing = asHttpError(query.error)?.status === 404;
  const baselineVersion =
    baseline !== undefined && baseline.url === preview?.url
      ? baseline.version
      : undefined;
  const loadedVersion = isMissing
    ? null
    : (preview?.version ?? baselineVersion);
  const isSelfUpdating = updatesByItself(preview, isHtmlPreview);
  const versionQuery = useFileVersion(watchedFile, {
    enabled: isPanelOpen && isShown && (preview !== undefined || query.isError),
    loadedVersion,
    settleLimitMs:
      preview?.kind === "text" && !isHtmlPreview
        ? TEXT_SETTLE_LIMIT_MS
        : Number.POSITIVE_INFINITY,
  });

  const loadedAt = Math.max(query.dataUpdatedAt, query.errorUpdatedAt);
  const observed =
    versionQuery.data !== undefined && versionQuery.dataUpdatedAt >= loadedAt
      ? versionQuery.data
      : undefined;
  if (
    preview !== undefined &&
    loadedVersion === undefined &&
    observed?.version
  ) {
    setBaseline({ url: preview.url, version: observed.version });
  }
  const isChanged =
    observed !== undefined &&
    loadedVersion !== undefined &&
    observed.version !== loadedVersion;
  const newVersion = observed?.version ?? null;
  const loadsByItself =
    newVersion !== null &&
    (isMissing ||
      (query.isError && preview === undefined) ||
      (isChanged && isSelfUpdating));

  useEffect(() => {
    if (!loadsByItself || attemptedVersion.current === newVersion) return;
    if (hasSelectionWithin(rootRef.current)) {
      setHeldVersion(newVersion);
      return;
    }
    attemptedVersion.current = newVersion;
    void refetch({ cancelRefetch: false });
  }, [loadsByItself, newVersion, refetch]);

  const status = ((): FilePreviewStatus => {
    if (!isChanged || isMissing || preview === undefined) return "current";
    if (newVersion === null) return "deleted";
    return isSelfUpdating && heldVersion !== newVersion && !query.isError
      ? "current"
      : "changed";
  })();

  const refresh = () => {
    setIsRefreshing(true);
    void loadLatest({ query, shownVersion: loadedVersion, watchedFile }).then(
      (outcome) => {
        setIsRefreshing(false);
        if (outcome === "unchanged") setReloadCount((count) => count + 1);
      },
    );
  };

  return {
    contentUrl:
      preview === undefined
        ? null
        : preview.version === undefined || preview.version === first?.version
          ? preview.url
          : buildVersionedFileUrl(preview.url, preview.version),
    isRefreshing,
    refresh,
    reloadCount,
    rootRef,
    status,
  };
}
