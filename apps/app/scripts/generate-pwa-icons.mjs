import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(appDir, "public");
const checkOnly = process.argv.includes("--check");

const faviconColorValues = {
  red: "#e5484d",
  orange: "#f76b15",
  yellow: "#ffba18",
  green: "#30a46c",
  teal: "#12a594",
  blue: "#0090ff",
  purple: "#8e4ec6",
  pink: "#d6409f",
};

const icons = [
  "icon-192.png",
  "icon-512.png",
  "icon-192-maskable.png",
  "icon-512-maskable.png",
  // Opaque tile: iOS renders transparency in touch icons as black,
  // and the system's dark/tinted home-screen treatments need a full-bleed
  // opaque source.
  "apple-touch-icon.png",
];

// Monochrome manifest icons (purpose: "monochrome") are alpha masks — the
// platform supplies the fill color when tinting (Android themed icons,
// notification badges) — so a single color-independent asset serves every
// manifest variant.
const monochromeIcons = [
  { source: "icon-192.png", target: "icon-monochrome-192.png" },
  { source: "icon-512.png", target: "icon-monochrome-512.png" },
];

const mismatches = [];

function parseHex(hex) {
  return [1, 3, 5].map((index) =>
    Number.parseInt(hex.slice(index, index + 2), 16),
  );
}

function outputFileName(file, color) {
  return file.replace(/\.png$/u, `-${color}.png`);
}

function glyphCoverage(luma) {
  const position = Math.min(1, Math.max(0, (luma - 14) / 46));
  return position * position * (3 - 2 * position);
}

function pixelLuma(data, index) {
  return (
    0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2]
  );
}

function tintTileIcon(data, colorRgb) {
  const output = Buffer.from(data);
  for (let index = 0; index < output.length; index += 4) {
    const luma = pixelLuma(data, index);
    const coverage = glyphCoverage(luma);
    if (coverage === 0) continue;
    const shade = Math.min(1.25, 0.5 + luma / 260);
    for (let channel = 0; channel < 3; channel += 1) {
      output[index + channel] = Math.min(
        255,
        Math.round(
          colorRgb[channel] * shade * coverage +
            data[index + channel] * (1 - coverage),
        ),
      );
    }
  }
  return output;
}

async function generatedPng(file, hex) {
  const { data, info } = await sharp(join(publicDir, file))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const output = tintTileIcon(data, parseHex(hex));

  return sharp(output, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

function generatedManifest(baseManifest, color) {
  return Buffer.from(
    `${JSON.stringify(
      {
        ...baseManifest,
        icons: baseManifest.icons.map((icon) =>
          icon.purpose === "monochrome"
            ? icon
            : {
                ...icon,
                src: icon.src.replace(/\.png$/u, `-${color}.png`),
              },
        ),
      },
      null,
      2,
    )}\n`,
  );
}

// Platforms use only the alpha channel of a monochrome icon as the tint
// mask, so the glyph's brightness (against the tile's black backing) becomes
// alpha, using the same mask tintTileIcon uses to find glyph pixels.
async function generatedMonochromePng(sourceFile) {
  const { data, info } = await sharp(join(publicDir, sourceFile))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const output = Buffer.from(data);
  for (let index = 0; index < output.length; index += 4) {
    const maskAlpha = Math.round(
      glyphCoverage(pixelLuma(data, index)) * data[index + 3],
    );
    output[index] = 255;
    output[index + 1] = 255;
    output[index + 2] = 255;
    output[index + 3] = maskAlpha;
  }
  return sharp(output, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

async function writeOrCheck(fileName, content) {
  const filePath = join(publicDir, fileName);
  const existing = await readFile(filePath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing?.equals(content)) return;
  if (checkOnly) {
    mismatches.push(fileName);
    return;
  }

  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, content);
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

const baseManifest = JSON.parse(
  await readFile(join(publicDir, "manifest.webmanifest"), "utf8"),
);

for (const monochromeIcon of monochromeIcons) {
  await writeOrCheck(
    monochromeIcon.target,
    await generatedMonochromePng(monochromeIcon.source),
  );
}

for (const [color, hex] of Object.entries(faviconColorValues)) {
  for (const file of icons) {
    await writeOrCheck(
      outputFileName(file, color),
      await generatedPng(file, hex),
    );
  }

  await writeOrCheck(
    `manifest-${color}.webmanifest`,
    generatedManifest(baseManifest, color),
  );
}

if (mismatches.length > 0) {
  console.error(
    [
      "Generated PWA icon assets are out of date:",
      ...mismatches.map((fileName) => `  ${fileName}`),
      "Run `pnpm --filter @bb/app generate:pwa-icons`.",
    ].join("\n"),
  );
  process.exitCode = 1;
}
