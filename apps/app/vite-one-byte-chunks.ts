import type { Plugin } from "vite";

const NON_ASCII = /(\\*)([^\0-\x7f])/g;
const RAW_TEMPLATE_WITH_NON_ASCII = /String\.raw`[^`]*[^\0-\x7f]/;

export function escapeNonAscii(code: string): string {
  if (RAW_TEMPLATE_WITH_NON_ASCII.test(code)) return code;
  return code.replace(NON_ASCII, (_, slashes: string, character: string) => {
    const kept = slashes.length % 2 === 1 ? slashes.slice(1) : slashes;
    const unit = character.charCodeAt(0).toString(16).padStart(4, "0");
    return `${kept}\\u${unit}`;
  });
}

export function oneByteChunks(): Plugin {
  return {
    name: "bb:one-byte-chunks",
    apply: "build",
    generateBundle: {
      order: "pre",
      handler(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === "chunk") chunk.code = escapeNonAscii(chunk.code);
        }
      },
    },
  };
}
