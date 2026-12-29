import { useEffect, useRef, useState, type CSSProperties } from "react";
import { HTML_PREVIEW_SCROLL_PARAM } from "@bb/server-contract";
import { cn } from "@bb/shared-ui/lib/utils";

const FRAME_STYLE = {
  width: "100%",
  height: "100%",
  border: 0,
} as CSSProperties;

const SCROLL_MESSAGE_TYPE = "bb-preview-scroll";

interface ScrollPosition {
  x: number;
  y: number;
}

function readScrollMessage(data: unknown): ScrollPosition | null {
  if (typeof data !== "object" || data === null) return null;
  if (!("type" in data) || data.type !== SCROLL_MESSAGE_TYPE) return null;
  if (!("x" in data) || !("y" in data)) return null;
  const { x, y } = data;
  return Number.isFinite(x) && Number.isFinite(y)
    ? { x: Number(x), y: Number(y) }
    : null;
}

function frameUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${HTML_PREVIEW_SCROLL_PARAM}=1`;
}

export function HtmlPreviewFrame({
  onError,
  onLoad,
  reloadKey,
  sandbox,
  title,
  url,
}: {
  onError: () => void;
  onLoad: () => void;
  reloadKey: string;
  sandbox: string;
  title: string;
  url: string;
}) {
  const [shownKey, setShownKey] = useState(reloadKey);
  const shownFrame = useRef<HTMLIFrameElement>(null);
  const position = useRef<ScrollPosition>({ x: 0, y: 0 });
  const keys = shownKey === reloadKey ? [shownKey] : [shownKey, reloadKey];

  useEffect(() => {
    const remember = (event: MessageEvent<unknown>) => {
      if (event.source !== shownFrame.current?.contentWindow) return;
      const next = readScrollMessage(event.data);
      if (next !== null) position.current = next;
    };
    window.addEventListener("message", remember);
    return () => window.removeEventListener("message", remember);
  }, []);

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {keys.map((key) => {
        const isShown = key === shownKey;
        return (
          <iframe
            key={key}
            ref={isShown ? shownFrame : undefined}
            title={title}
            src={frameUrl(url)}
            sandbox={sandbox}
            style={FRAME_STYLE}
            aria-hidden={isShown ? undefined : true}
            className={cn(
              "absolute inset-0",
              !isShown && "pointer-events-none opacity-0",
            )}
            onLoad={(event) => {
              if (key !== reloadKey) return;
              if (!isShown) {
                event.currentTarget.contentWindow?.postMessage(
                  { type: SCROLL_MESSAGE_TYPE, ...position.current },
                  "*",
                );
                setShownKey(key);
              }
              onLoad();
            }}
            onError={onError}
          />
        );
      })}
    </div>
  );
}
