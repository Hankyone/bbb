import { appToast } from "@/components/ui/app-toast";
import { fetchServer } from "@/lib/direct-link-base-url";
import { getNativeShell } from "@/lib/native-shell/native-shell";

const OBJECT_URL_REVOKE_DELAY_MS = 60_000;

export type SaveFileRequest =
  | { fileName: string; url: string }
  | { fileName: string; blob: Blob };

export type SaveFileOutcome = "started" | "failed";

export function canSaveFileNatively(): boolean {
  return getNativeShell()?.handshake.nativeDownloads === true;
}

async function readShownFile(url: string): Promise<Blob | null> {
  try {
    const response = await fetchServer(url, { cache: "no-cache" });
    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  }
}

export async function saveShownFile(request: {
  fileName: string;
  url: string;
}): Promise<SaveFileOutcome> {
  if (getNativeShell() !== null) return saveFile(request);
  const blob = await readShownFile(request.url);
  return saveFile(
    blob === null ? request : { blob, fileName: request.fileName },
  );
}

export async function saveFile(
  request: SaveFileRequest,
): Promise<SaveFileOutcome> {
  let objectUrl: string | null = null;
  try {
    const href =
      "blob" in request
        ? (objectUrl = URL.createObjectURL(request.blob))
        : request.url;
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = request.fileName;
    anchor.rel = "noopener";
    document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
    return "started";
  } catch (error) {
    appToast.error(`Couldn't save ${request.fileName}`, {
      description:
        error instanceof Error
          ? error.message
          : "Could not start the download.",
    });
    return "failed";
  } finally {
    if (objectUrl !== null) {
      const href = objectUrl;
      setTimeout(() => URL.revokeObjectURL(href), OBJECT_URL_REVOKE_DELAY_MS);
    }
  }
}
