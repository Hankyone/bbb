import { describe, expect, it, vi } from "vitest";
import { clipboardFileName, readClipboardAttachment } from "./clipboard";

describe("clipboardFileName", () => {
  it.each([
    ['{"ok":true}', "clipboard.json"],
    ["# Notes\n\n- one", "clipboard.md"],
    ["name,value\na,1", "clipboard.csv"],
    ["<!doctype html><html></html>", "clipboard.html"],
    ['<?xml version="1.0"?><root/>', "clipboard.xml"],
    ["ordinary text", "clipboard.txt"],
  ])("detects %s", (input, filename) => {
    expect(clipboardFileName(input).filename).toBe(filename);
  });
});

function clipboardItem(entries: Record<string, Blob>): ClipboardItem {
  return {
    types: Object.keys(entries),
    presentationStyle: "unspecified",
    getType: async (type: string) => entries[type]!,
  } as ClipboardItem;
}

describe("readClipboardAttachment", () => {
  it("takes text from the single read so iOS does not ask twice", async () => {
    const readText = vi.fn(async () => "second prompt");
    const attachment = await readClipboardAttachment({
      read: async () => [
        clipboardItem({
          "text/html": new Blob(["<b>hi</b>"], { type: "text/html" }),
          "text/plain": new Blob(["# Title"], { type: "text/plain" }),
        }),
      ],
      readText,
    });
    expect(readText).not.toHaveBeenCalled();
    expect(attachment?.filename).toBe("clipboard.md");
    expect(await attachment?.blob.text()).toBe("# Title");
  });

  it("prefers an image over text", async () => {
    const attachment = await readClipboardAttachment({
      read: async () => [
        clipboardItem({ "text/plain": new Blob(["caption"]) }),
        clipboardItem({ "image/jpeg": new Blob(["jpg"], { type: "image/jpeg" }) }),
      ],
      readText: async () => "",
    });
    expect(attachment?.filename).toBe("clipboard.jpg");
  });

  it("reports an empty clipboard", async () => {
    const attachment = await readClipboardAttachment({
      read: async () => [clipboardItem({ "text/plain": new Blob(["  \n"]) })],
      readText: async () => "",
    });
    expect(attachment).toBeNull();
  });
});
