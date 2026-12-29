import { useEffect, useRef, useState } from "react";
import { Button } from "@bb/shared-ui/button";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { cn } from "@bb/shared-ui/lib/utils";
import { SourceLoadingSkeleton } from "@/components/code/code-loading-skeletons";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import { loadPdfBlob, prefersSafariPdfViewer } from "./pdf-source";

interface PdfFilePreviewProps {
  path: string;
  reloadCount: number;
  url: string;
}

interface PdfFrame {
  key: string;
  url: string;
}

export function PdfFilePreview(props: PdfFilePreviewProps) {
  return prefersSafariPdfViewer(navigator) ? (
    <SafariPdfPreview {...props} />
  ) : (
    <InlinePdfPreview {...props} />
  );
}

function SafariPdfPreview({ path, url }: PdfFilePreviewProps) {
  const navigation = useAppNavigationHost();
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="max-w-md break-all text-sm text-muted-foreground">
        {path.split(/[\\/]/u).at(-1)}
      </p>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          navigation.openUrl({
            url: new URL(url, window.location.href).href,
          })
        }
      >
        Open in Safari
      </Button>
    </div>
  );
}

async function keepPdfPlace(from: PdfFrame, to: PdfFrame): Promise<void> {
  const desktop = getBbDesktopInfo();
  try {
    await desktop?.keepPdfPlace?.({ fromUrl: from.url, toUrl: to.url });
  } catch {
    return;
  }
}

function InlinePdfPreview({ path, reloadCount, url }: PdfFilePreviewProps) {
  const key = `${url}#${reloadCount}`;
  const [shown, setShown] = useState<PdfFrame | null>(null);
  const [next, setNext] = useState<PdfFrame | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(
    null,
  );
  const [attempt, setAttempt] = useState(0);
  const objectUrls = useRef(new Set<string>());

  useEffect(() => {
    const controller = new AbortController();
    void loadPdfBlob(url, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        const objectUrl = URL.createObjectURL(blob);
        objectUrls.current.add(objectUrl);
        setError(null);
        setNext({ key: `${key}#${attempt}`, url: objectUrl });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError({
          key,
          message: cause instanceof Error ? cause.message : String(cause),
        });
      });
    return () => controller.abort();
  }, [attempt, key, url]);

  useEffect(() => {
    const urls = objectUrls.current;
    return () => {
      for (const objectUrl of urls) URL.revokeObjectURL(objectUrl);
      urls.clear();
    };
  }, []);

  const show = async (frame: PdfFrame) => {
    if (shown !== null) await keepPdfPlace(shown, frame);
    setShown(frame);
    setNext((current) => (current?.key === frame.key ? null : current));
    for (const objectUrl of objectUrls.current) {
      if (objectUrl === frame.url || objectUrl === next?.url) continue;
      URL.revokeObjectURL(objectUrl);
      objectUrls.current.delete(objectUrl);
    }
  };

  if (error?.key === key && shown === null) {
    return (
      <EmptyStatePanel role="alert" className="mx-4 mt-4 rounded-lg">
        <p>Failed to load PDF: {error.message}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => {
            setError(null);
            setAttempt((current) => current + 1);
          }}
        >
          Retry
        </Button>
      </EmptyStatePanel>
    );
  }

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
      {shown === null ? (
        <div role="status" aria-label={`Loading ${path}`}>
          <SourceLoadingSkeleton />
        </div>
      ) : null}
      {[shown, next].map((frame) =>
        frame === null ? null : (
          <iframe
            key={frame.key}
            src={frame.url}
            title={path}
            aria-hidden={frame === shown ? undefined : true}
            className={cn(
              "absolute inset-0 h-full w-full border-0",
              frame === shown ? "z-10" : "pointer-events-none opacity-0",
            )}
            onLoad={() => {
              if (frame !== shown) void show(frame);
            }}
          />
        ),
      )}
    </div>
  );
}
