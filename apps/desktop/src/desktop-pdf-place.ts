import { bbDesktopKeepPdfPlaceRequestSchema } from "@bb/desktop-contract";
import { ipcMain } from "electron";
import { z } from "zod";
import { BB_DESKTOP_KEEP_PDF_PLACE_CHANNEL } from "./desktop-window-command-ipc.js";

const PDF_VIEWER_URL_PREFIX =
  "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const PDF_READY_TIMEOUT_MS = 5_000;
const PDF_READY_INTERVAL_MS = 50;

const pdfPlaceSchema = z
  .object({
    fit: z.string(),
    left: z.number(),
    page: z.number().int().nonnegative(),
    top: z.number(),
    zoom: z.number().positive(),
  })
  .strict();
type PdfPlace = z.infer<typeof pdfPlaceSchema>;

const READ_PLACE_SCRIPT = `(() => {
  const viewport = document.querySelector("pdf-viewer")?.viewport;
  if (!viewport?.getDocumentDimensions()?.width) return null;
  const page = viewport.getMostVisiblePage();
  const { x, y } = viewport.getPageScreenRect(page);
  return { fit: String(viewport.fittingType), left: x, page, top: y, zoom: viewport.getZoom() };
})()`;

function restorePlaceScript(place: PdfPlace): string {
  return `(() => {
  const place = ${JSON.stringify(place)};
  const viewport = document.querySelector("pdf-viewer")?.viewport;
  if (!viewport?.getDocumentDimensions()?.width) return false;
  if (place.fit === "none") viewport.setZoom(place.zoom);
  else viewport.setFittingType(place.fit);
  viewport.goToPage(place.page);
  const { x, y } = viewport.getPageScreenRect(viewport.getMostVisiblePage());
  const { x: left, y: top } = viewport.position;
  viewport.setPosition({ x: left + x - place.left, y: top + y - place.top });
  return true;
})()`;
}

export interface PdfFrameNode {
  executeJavaScript(code: string): Promise<unknown>;
  framesInSubtree: readonly PdfFrameNode[];
  parent: PdfFrameNode | null;
  url: string;
}

function findPdfViewer(root: PdfFrameNode, url: string): PdfFrameNode | null {
  return (
    root.framesInSubtree.find(
      (frame) =>
        frame.url.startsWith(PDF_VIEWER_URL_PREFIX) &&
        frame.parent?.url.split("#")[0] === url,
    ) ?? null
  );
}

export async function keepPdfPlace(
  root: PdfFrameNode,
  request: { fromUrl: string; toUrl: string },
): Promise<void> {
  const from = findPdfViewer(root, request.fromUrl);
  if (from === null) return;
  const place = pdfPlaceSchema
    .nullable()
    .parse(await from.executeJavaScript(READ_PLACE_SCRIPT));
  if (place === null) return;
  const script = restorePlaceScript(place);
  const deadline = Date.now() + PDF_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const to = findPdfViewer(root, request.toUrl);
    if (to !== null && (await to.executeJavaScript(script)) === true) return;
    await new Promise((resolve) => setTimeout(resolve, PDF_READY_INTERVAL_MS));
  }
}

export function registerDesktopPdfPlaceIpc(
  applicationWindowWebContentsIds: ReadonlySet<number>,
): void {
  ipcMain.handle(
    BB_DESKTOP_KEEP_PDF_PLACE_CHANNEL,
    async (event, payload: unknown) => {
      if (!applicationWindowWebContentsIds.has(event.sender.id)) {
        throw new Error("PDF positions are limited to bb windows");
      }
      await keepPdfPlace(
        event.sender.mainFrame,
        bbDesktopKeepPdfPlaceRequestSchema.parse(payload),
      );
    },
  );
}
