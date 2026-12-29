import type { ExperimentalFileOpenOptions } from "@get-bb/plugin-sdk";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@bb/shared-ui/context-menu";
import { useLiveFileOpenTargets } from "@/hooks/useLiveFileOpenTargets";
import { resolveLiveFilePath } from "@/hooks/useResolvedLiveFileTarget";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  getFileBasename,
  getExperimentalFileLocationStart,
} from "@/lib/live-file-navigation";
import { getFileOpenerClaim } from "@/lib/plugin-slot-resolvers";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { partitionFileManagerTarget } from "@/lib/workspace-open-target-preference";

export function ExperimentalFileLinkMenu({
  intent,
}: {
  intent: ExperimentalFileOpenOptions;
}) {
  const navigation = useAppNavigationHost();
  const localTargets = useLiveFileOpenTargets(intent.target);
  const absolutePath =
    localTargets.root.status === "available"
      ? resolveLiveFilePath(localTargets.root, intent.target.path)
      : null;
  const fileOpeners = usePluginSlotKind("fileOpeners");
  const matchingOpeners =
    intent.target.kind === "workspace" &&
    intent.target.experimental_ref !== undefined
      ? []
      : (getFileOpenerClaim(fileOpeners, intent.target.path)?.claimants ?? []);
  const location = getExperimentalFileLocationStart(intent.location);
  const { fileManager, others: otherTargets } = partitionFileManagerTarget(
    localTargets.fileOpenTargets,
  );

  return (
    <>
      <ContextMenuItem onSelect={() => navigation.openFilePreview(intent)}>
        Open preview
      </ContextMenuItem>
      {matchingOpeners.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>Open with</ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-52">
            <ContextMenuItem
              onSelect={() =>
                navigation.openFilePreview({ ...intent, viewer: "builtin" })
              }
            >
              BB preview
            </ContextMenuItem>
            {matchingOpeners.map((opener) => (
              <ContextMenuItem
                key={`${opener.pluginId}:${opener.id}`}
                onSelect={() =>
                  navigation.openFilePreview({
                    ...intent,
                    viewer: {
                      pluginId: opener.pluginId,
                      openerId: opener.id,
                    },
                  })
                }
              >
                {opener.title}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuItem
        disabled={!localTargets.canOpenExternally}
        onSelect={() => navigation.openFileExternally(intent)}
      >
        Open externally
      </ContextMenuItem>
      {absolutePath !== null && fileManager !== null ? (
        <ContextMenuItem
          onSelect={() => {
            void localTargets.openPathInFileTarget({
              columnNumber: location.columnNumber,
              lineNumber: location.lineNumber,
              path: absolutePath,
              rememberTarget: false,
              targetId: fileManager.id,
            });
          }}
        >
          Show in {fileManager.label}
        </ContextMenuItem>
      ) : null}
      {absolutePath !== null && otherTargets.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>Open in</ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-52">
            {otherTargets.map((target) => (
              <ContextMenuItem
                key={target.id}
                onSelect={() => {
                  void localTargets.openPathInFileTarget({
                    columnNumber: location.columnNumber,
                    lineNumber: location.lineNumber,
                    path: absolutePath,
                    rememberTarget: false,
                    targetId: target.id,
                  });
                }}
              >
                {target.label}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem
        onSelect={() => {
          void copyToClipboardWithToast(absolutePath ?? intent.target.path, {
            successMessage: "File path copied",
            errorMessage: "Failed to copy file path",
          });
        }}
      >
        Copy file path
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => {
          void copyToClipboardWithToast(getFileBasename(intent.target.path), {
            successMessage: "File name copied",
            errorMessage: "Failed to copy file name",
          });
        }}
      >
        Copy file name
      </ContextMenuItem>
    </>
  );
}
