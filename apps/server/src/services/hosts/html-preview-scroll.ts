import { HTML_PREVIEW_SCROLL_PARAM } from "@bb/server-contract";
import type { FileResponseSource } from "../files/file-stream-response.js";

const RESTORE_TIMEOUT_MS = 3_000;

const SCROLL_SCRIPT = new TextEncoder().encode(
  `\n<script>(() => {
  const type = ${JSON.stringify(HTML_PREVIEW_SCROLL_PARAM)};
  let queued = false;
  let target = null;
  const report = () => {
    queued = false;
    parent.postMessage({ type, x: scrollX, y: scrollY }, "*");
  };
  const stop = () => { target = null; };
  const restore = () => {
    if (target === null) return;
    scrollTo({ left: target.x, top: target.y, behavior: "instant" });
    if (Math.abs(scrollY - target.y) < 2 && Math.abs(scrollX - target.x) < 2) stop();
    else requestAnimationFrame(restore);
  };
  addEventListener("scroll", () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(report);
  }, { passive: true });
  for (const name of ["wheel", "touchstart", "keydown", "pointerdown"]) {
    addEventListener(name, stop, { passive: true });
  }
  addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.type !== type) return;
    target = { x: Number(event.data.x) || 0, y: Number(event.data.y) || 0 };
    setTimeout(stop, ${RESTORE_TIMEOUT_MS});
    restore();
  });
})();</script>\n`,
);

export function asksForHtmlPreviewScroll(request: Request): boolean {
  return new URL(request.url).searchParams.has(HTML_PREVIEW_SCROLL_PARAM);
}

export function isHtml(headers: Headers): boolean {
  return headers.get("content-type")?.startsWith("text/html") === true;
}

export function withHtmlPreviewScroll(
  source: FileResponseSource,
): FileResponseSource {
  const fileBytes = source.sizeBytes;
  return {
    ...source,
    sizeBytes: fileBytes + SCROLL_SCRIPT.byteLength,
    entityTag: source.entityTag.replace(/"$/u, '-scroll"'),
    async open(signal) {
      const reader = await source.open(signal);
      return {
        ...reader,
        async read(offset, length) {
          const end = offset + length;
          if (end <= fileBytes) return reader.read(offset, length);
          const script = SCROLL_SCRIPT.subarray(
            Math.max(0, offset - fileBytes),
            end - fileBytes,
          );
          if (offset >= fileBytes) return script;
          const content = await reader.read(offset, fileBytes - offset);
          const bytes = new Uint8Array(content.byteLength + script.byteLength);
          bytes.set(content);
          bytes.set(script, content.byteLength);
          return bytes;
        },
      };
    },
  };
}
