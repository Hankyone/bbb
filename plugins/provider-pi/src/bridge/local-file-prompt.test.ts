import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { extractPiPromptInput } from "./turn-input.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it.each([
  ["clipboard.txt", "text/plain", "First line.\nSecond line."],
  ["clipboard.json", "application/json", '{"ok":true}'],
  ["notes.md", "application/octet-stream", "# Hello"],
])(
  "inlines %s through the native Pi input path",
  (name, mimeType, contents) => {
    const directory = mkdtempSync(join(tmpdir(), "pi-local-file-"));
    directories.push(directory);
    const path = join(directory, name);
    writeFileSync(path, contents);
    expect(
      extractPiPromptInput([
        { type: "text", text: "Read this.", mentions: [] },
        {
          type: "localFile",
          path,
          name,
          mimeType,
          sizeBytes: Buffer.byteLength(contents),
        },
      ]),
    ).toEqual({
      text: `Read this.\nAttached file "${name}":\n\n${contents}`,
      images: [],
    });
  },
);

it.each([
  ["report.pdf", "application/pdf", "%PDF-fake"],
  ["huge.txt", "text/plain", "a".repeat(256 * 1024 + 1)],
  ["binary.txt", "text/plain", "a\0b"],
])(
  "keeps %s as an explicit Read-tool attachment",
  (name, mimeType, contents) => {
    const directory = mkdtempSync(join(tmpdir(), "pi-local-file-"));
    directories.push(directory);
    const path = join(directory, name);
    writeFileSync(path, contents);
    const sizeBytes = Buffer.byteLength(contents);
    expect(
      extractPiPromptInput([
        { type: "localFile", path, name, mimeType, sizeBytes },
      ]),
    ).toEqual({
      text: `[Attached file "${name}" (${mimeType}, ${sizeBytes} bytes). It is on disk at ${path}. Use the Read tool to view it.]`,
      images: [],
    });
  },
);

it("keeps an unreadable attachment discoverable", () => {
  expect(
    extractPiPromptInput([
      {
        type: "localFile",
        path: "/no/such/clipboard.txt",
        name: "clipboard.txt",
        mimeType: "text/plain",
        sizeBytes: 47,
      },
    ]),
  ).toEqual({
    text: '[Attached file "clipboard.txt" (text/plain, 47 bytes). It is on disk at /no/such/clipboard.txt. Use the Read tool to view it.]',
    images: [],
  });
});
