import { useCallback, useMemo, useState } from "react";
import type {
  ThreadStorageFileTabState,
  WorkspaceFileTabState,
} from "@bb/client-core";
import type { ThreadSecondaryPanel } from "@/lib/thread-secondary-panel";
import type { FileOpenerOverride } from "@/lib/plugin-slot-resolvers";

type ThreadSecondaryPanelThreadId = string | undefined;

type ThreadSecondaryPanelOpenHandler = (panel: ThreadSecondaryPanel) => void;
export interface ThreadSecondaryPanelFileOpenOptions {
  viewer?: FileOpenerOverride;
}
export type ThreadSecondaryPanelWorkspaceFileOpenHandler = (
  file: WorkspaceFileTabState,
  options?: ThreadSecondaryPanelFileOpenOptions,
) => void;
export type ThreadSecondaryPanelStorageFileOpenHandler = (
  file: ThreadStorageFileTabState,
  options?: ThreadSecondaryPanelFileOpenOptions,
) => void;

export interface UseThreadSecondaryPanelVisibilityArgs {
  closePersistedPanel: () => void;
  drawerVisibility: ThreadSecondaryPanelDrawerVisibility;
  isCompactViewport: boolean;
  isPersistedOpen: boolean;
  openPersistedPanel: ThreadSecondaryPanelOpenHandler;
  openPersistedStorageFile: ThreadSecondaryPanelStorageFileOpenHandler;
  openPersistedWorkspaceFile: ThreadSecondaryPanelWorkspaceFileOpenHandler;
  togglePersistedPanel: () => void;
}

interface UseThreadSecondaryPanelDrawerVisibilityArgs {
  isCompactViewport: boolean;
  threadId: ThreadSecondaryPanelThreadId;
}

interface ThreadSecondaryPanelDrawerVisibility {
  closeDrawer: () => void;
  closeContentDrawer: () => void;
  isDrawerVisible: boolean;
  openDrawer: (forContent?: boolean) => void;
  toggleDrawer: () => void;
}

interface ThreadSecondaryPanelVisibility {
  closePanel: () => void;
  isOpen: boolean;
  openCompactDrawer: () => void;
  openPanel: ThreadSecondaryPanelOpenHandler;
  openStorageFile: ThreadSecondaryPanelStorageFileOpenHandler;
  openWorkspaceFile: ThreadSecondaryPanelWorkspaceFileOpenHandler;
  togglePanel: () => void;
}

function hasThreadId(
  threadId: ThreadSecondaryPanelThreadId,
): threadId is string {
  return threadId !== undefined && threadId.length > 0;
}

export function useThreadSecondaryPanelDrawerVisibility({
  isCompactViewport,
  threadId,
}: UseThreadSecondaryPanelDrawerVisibilityArgs): ThreadSecondaryPanelDrawerVisibility {
  const [openDrawerState, setOpenDrawerState] = useState<{
    threadId: string;
    openedForContent: boolean;
  } | null>(null);

  const [drawerResetInputs, setDrawerResetInputs] = useState({
    isCompactViewport,
    threadId,
  });
  if (
    drawerResetInputs.threadId !== threadId ||
    drawerResetInputs.isCompactViewport !== isCompactViewport
  ) {
    setDrawerResetInputs({ isCompactViewport, threadId });
    if (drawerResetInputs.threadId !== threadId || !isCompactViewport) {
      setOpenDrawerState(null);
    }
  }

  const openDrawerForCurrentThread = useCallback(
    (forContent: boolean) => {
      if (!hasThreadId(threadId)) {
        return;
      }
      setOpenDrawerState((current) => {
        if (current?.threadId === threadId && forContent) return current;
        return { threadId, openedForContent: forContent };
      });
    },
    [threadId],
  );

  const closeDrawerForCurrentThread = useCallback(() => {
    setOpenDrawerState((current) =>
      current?.threadId === threadId ? null : current,
    );
  }, [threadId]);

  const closeContentDrawer = useCallback(() => {
    setOpenDrawerState((current) =>
      current !== null &&
      current.threadId === threadId &&
      current.openedForContent
        ? null
        : current,
    );
  }, [threadId]);

  const openDrawer = useCallback(
    (forContent = true) => {
      if (!isCompactViewport) {
        return;
      }
      openDrawerForCurrentThread(forContent);
    },
    [isCompactViewport, openDrawerForCurrentThread],
  );

  const isDrawerVisible =
    isCompactViewport &&
    hasThreadId(threadId) &&
    openDrawerState?.threadId === threadId;

  const toggleDrawer = useCallback(() => {
    if (!isCompactViewport) {
      return;
    }
    if (isDrawerVisible) {
      closeDrawerForCurrentThread();
      return;
    }
    openDrawerForCurrentThread(false);
  }, [
    closeDrawerForCurrentThread,
    isCompactViewport,
    isDrawerVisible,
    openDrawerForCurrentThread,
  ]);

  return useMemo(
    () => ({
      closeDrawer: closeDrawerForCurrentThread,
      closeContentDrawer,
      isDrawerVisible,
      openDrawer,
      toggleDrawer,
    }),
    [
      closeDrawerForCurrentThread,
      closeContentDrawer,
      isDrawerVisible,
      openDrawer,
      toggleDrawer,
    ],
  );
}

export function useThreadSecondaryPanelVisibility({
  closePersistedPanel,
  drawerVisibility,
  isCompactViewport,
  isPersistedOpen,
  openPersistedPanel,
  openPersistedStorageFile,
  openPersistedWorkspaceFile,
  togglePersistedPanel,
}: UseThreadSecondaryPanelVisibilityArgs): ThreadSecondaryPanelVisibility {
  const {
    closeDrawer,
    isDrawerVisible,
    openDrawer: openCompactDrawer,
    toggleDrawer,
  } = drawerVisibility;
  const isOpen = isCompactViewport ? isDrawerVisible : isPersistedOpen;

  const openPanel = useCallback<ThreadSecondaryPanelOpenHandler>(
    (panel) => {
      openPersistedPanel(panel);
      openCompactDrawer(false);
    },
    [openCompactDrawer, openPersistedPanel],
  );

  const openWorkspaceFile =
    useCallback<ThreadSecondaryPanelWorkspaceFileOpenHandler>(
      (file, options) => {
        if (options !== undefined) openPersistedWorkspaceFile(file, options);
        else openPersistedWorkspaceFile(file);
        openCompactDrawer();
      },
      [openCompactDrawer, openPersistedWorkspaceFile],
    );

  const openStorageFile =
    useCallback<ThreadSecondaryPanelStorageFileOpenHandler>(
      (file, options) => {
        if (options !== undefined) openPersistedStorageFile(file, options);
        else openPersistedStorageFile(file);
        openCompactDrawer();
      },
      [openCompactDrawer, openPersistedStorageFile],
    );

  const closePanel = useCallback(() => {
    if (isCompactViewport) {
      closeDrawer();
      return;
    }
    closePersistedPanel();
  }, [closeDrawer, closePersistedPanel, isCompactViewport]);

  const togglePanel = useCallback(() => {
    if (!isCompactViewport) {
      togglePersistedPanel();
      return;
    }
    toggleDrawer();
  }, [isCompactViewport, toggleDrawer, togglePersistedPanel]);

  return useMemo(
    () => ({
      closePanel,
      isOpen,
      openCompactDrawer,
      openPanel,
      openStorageFile,
      openWorkspaceFile,
      togglePanel,
    }),
    [
      closePanel,
      isOpen,
      openCompactDrawer,
      openPanel,
      openStorageFile,
      openWorkspaceFile,
      togglePanel,
    ],
  );
}
