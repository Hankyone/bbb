import { fetchWithAppSurface } from "@/lib/app-surface";

const PDF_MIME_TYPE = "application/pdf";
const PDF_END_MARKER = "%%EOF";
const PDF_TAIL_RANGE = "bytes=-2048";

type BrowserPlatform = Pick<
  Navigator,
  "maxTouchPoints" | "platform" | "userAgent"
>;

export function prefersSafariPdfViewer({
  maxTouchPoints,
  platform,
  userAgent,
}: BrowserPlatform): boolean {
  const isAppleWebKit = /\bAppleWebKit\//u.test(userAgent);
  const isIOSDevice =
    /\b(?:iPad|iPhone|iPod)\b/u.test(userAgent) ||
    (platform === "MacIntel" && maxTouchPoints > 1);
  return isAppleWebKit && isIOSDevice;
}

export async function requireCompletePdf(url: string): Promise<void> {
  const response = await fetchWithAppSurface(url, {
    cache: "no-store",
    headers: { range: PDF_TAIL_RANGE },
  });
  if (!response.ok || !(await response.text()).includes(PDF_END_MARKER)) {
    throw new Error("The PDF is not complete");
  }
}

export async function loadPdfBlob(
  url: string,
  signal: AbortSignal,
): Promise<Blob> {
  const response = await fetchWithAppSurface(url, {
    cache: "no-cache",
    signal,
  });
  if (!response.ok) {
    throw new Error(`PDF request failed with status ${response.status}.`);
  }
  const mimeType = response.headers.get("content-type")?.split(";", 1)[0];
  if (mimeType?.trim().toLowerCase() !== PDF_MIME_TYPE) {
    throw new Error("The file response was not a PDF.");
  }
  return new Blob([await response.arrayBuffer()], { type: PDF_MIME_TYPE });
}
