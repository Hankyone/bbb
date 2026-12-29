export type ClipboardFileType = {
  filename: string;
  mimeType: string;
};

export type ClipboardAttachment = {
  blob: Blob;
  filename: string;
};

type ClipboardReader = Pick<Clipboard, "readText"> & {
  read?: () => Promise<ClipboardItems>;
};

const TEXT_TYPES = ["text/plain", "text/uri-list"];

function textAttachment(text: string): ClipboardAttachment | null {
  if (text.trim().length === 0) return null;
  const detected = clipboardFileName(text);
  return {
    blob: new Blob([text], { type: detected.mimeType }),
    filename: detected.filename,
  };
}

export async function readClipboardAttachment(
  clipboard: ClipboardReader,
): Promise<ClipboardAttachment | null> {
  if (typeof clipboard.read !== "function") {
    return textAttachment(await clipboard.readText());
  }
  const items = await clipboard.read();
  for (const item of items) {
    const imageType = item.types.find((type) => type.startsWith("image/"));
    if (!imageType) continue;
    return {
      blob: await item.getType(imageType),
      filename: `clipboard.${extensionForImage(imageType)}`,
    };
  }
  for (const item of items) {
    const textType = TEXT_TYPES.find((type) => item.types.includes(type));
    if (!textType) continue;
    return textAttachment(await (await item.getType(textType)).text());
  }
  return null;
}

export function dispatchNativeDrop(
  target: HTMLElement,
  attachment: ClipboardAttachment,
): void {
  const data = new DataTransfer();
  data.items.add(
    new File([attachment.blob], attachment.filename, {
      type: attachment.blob.type || "application/octet-stream",
    }),
  );
  target.dispatchEvent(
    new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: data,
    }),
  );
}

export function extensionForImage(type: string): string {
  if (type === "image/jpeg") return "jpg";
  if (type === "image/webp") return "webp";
  if (type === "image/gif") return "gif";
  return "png";
}

function looksLikeCsv(text: string): boolean {
  const rows = text.trim().split(/\r?\n/).slice(0, 8);
  if (rows.length < 2) return false;
  const counts = rows.map((row) => row.split(",").length);
  return counts[0]! > 1 && counts.every((count) => count === counts[0]);
}

function looksLikeMarkdown(text: string): boolean {
  return /(^|\n)(#{1,6}\s|```|[-*+]\s|\d+\.\s)|\[[^\]]+\]\([^)]+\)/.test(text);
}

export function clipboardFileName(text: string): ClipboardFileType {
  const trimmed = text.trim();
  try {
    JSON.parse(trimmed);
    return { filename: "clipboard.json", mimeType: "application/json" };
  } catch {
  }

  if (/^<!doctype\s+html\b|^<html\b/i.test(trimmed)) {
    return { filename: "clipboard.html", mimeType: "text/html" };
  }
  if (/^<\?xml\b/i.test(trimmed)) {
    return { filename: "clipboard.xml", mimeType: "application/xml" };
  }
  if (looksLikeCsv(trimmed)) {
    return { filename: "clipboard.csv", mimeType: "text/csv" };
  }
  if (looksLikeMarkdown(trimmed)) {
    return { filename: "clipboard.md", mimeType: "text/markdown" };
  }
  return { filename: "clipboard.txt", mimeType: "text/plain" };
}
