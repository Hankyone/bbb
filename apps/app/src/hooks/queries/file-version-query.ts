import { focusManager, useQuery } from "@tanstack/react-query";
import { readFileVersion, type FileVersion } from "@/lib/file-preview-requests";
import { fileVersionQueryKey, type FileVersionScope } from "./query-keys";

const FILE_VERSION_CHECK_INTERVAL_MS = 5_000;
const FILE_VERSION_SETTLE_MS = 1_000;

export interface WatchedFile {
  scope: FileVersionScope;
  url: string;
}

interface ReadSettledFileVersionArgs {
  known: readonly (string | null | undefined)[];
  read: (signal: AbortSignal) => Promise<FileVersion>;
  settleLimitMs: number;
  signal: AbortSignal;
}

async function wait(delayMs: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export async function readSettledFileVersion({
  known,
  read,
  settleLimitMs,
  signal,
}: ReadSettledFileVersionArgs): Promise<FileVersion> {
  let seen = await read(signal);
  if (known.includes(seen.version)) return seen;
  const settleBy = Date.now() + settleLimitMs;
  for (;;) {
    await wait(FILE_VERSION_SETTLE_MS, signal);
    if (!focusManager.isFocused()) {
      throw new Error("The window was hidden before the file settled");
    }
    const next = await read(signal);
    if (next.version === seen.version || Date.now() >= settleBy) return next;
    seen = next;
  }
}

export function useFileVersion(
  file: WatchedFile | null,
  options: {
    enabled: boolean;
    loadedVersion: string | null | undefined;
    settleLimitMs: number;
  },
) {
  const { loadedVersion, settleLimitMs } = options;
  const scope = file?.scope ?? { kind: "host", id: "" };
  const url = file?.url ?? "";
  return useQuery<FileVersion>({
    queryKey: fileVersionQueryKey(scope, url),
    queryFn: ({ client, queryKey, signal }) =>
      readSettledFileVersion({
        known: [
          loadedVersion,
          client.getQueryData<FileVersion>(queryKey)?.version,
        ],
        read: (readSignal) => readFileVersion(url, readSignal),
        settleLimitMs,
        signal,
      }),
    enabled: options.enabled && file !== null,
    gcTime: 0,
    notifyOnChangeProps: ["data"],
    refetchInterval: FILE_VERSION_CHECK_INTERVAL_MS,
    refetchOnMount: "always",
    refetchOnReconnect: "always",
    refetchOnWindowFocus: "always",
    retry: false,
    staleTime: 0,
  });
}
