#!/usr/bin/env node
import { constants as zlibConstants, brotliCompress, gzip } from "node:zlib";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const DEFAULT_DIST_DIR = "apps/app/dist";
const DEFAULT_COMPRESSION_CONCURRENCY = 8;
const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_EXTENSIONS = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".mjs",
  ".svg",
  ".txt",
  ".wasm",
  ".webmanifest",
  ".xml",
]);

const BROTLI_QUALITY = 10;
const GZIP_LEVEL = 9;
const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_AGE_MS = 30 * DAY_MS;
const DIGEST_BYTES = 32;

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);

function usage() {
  console.error("Usage: node scripts/precompress-app-dist.mjs [dist-dir]");
}

async function walkFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nestedFiles = await Promise.all(
    entries.map((entry) => {
      const filePath = join(dir, entry.name);
      return entry.isDirectory() ? walkFiles(filePath) : [filePath];
    }),
  );
  return nestedFiles.flat();
}

function shouldPrecompress(filePath) {
  if (filePath.endsWith(".br") || filePath.endsWith(".gz")) {
    return false;
  }
  return COMPRESSIBLE_EXTENSIONS.has(extname(filePath));
}

async function defaultCacheDirectory() {
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: import.meta.dirname, encoding: "utf8" },
    );
    return join(stdout.trim(), "bb-cache", "precompressed");
  } catch {
    return null;
  }
}

const sha256 = (value) => createHash("sha256").update(value).digest();

async function readCached(path) {
  try {
    const entry = await readFile(path);
    const payload = entry.subarray(DIGEST_BYTES);
    if (!sha256(payload).equals(entry.subarray(0, DIGEST_BYTES))) return null;
    const now = new Date();
    if (now - (await stat(path)).mtime > DAY_MS) await utimes(path, now, now);
    return payload;
  } catch {
    return null;
  }
}

async function writeCached(path, payload) {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, Buffer.concat([sha256(payload), payload]));
    await rename(temporary, path);
  } catch {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function pruneCache(directory) {
  const cutoff = Date.now() - CACHE_MAX_AGE_MS;
  for (const path of await walkFiles(directory).catch(() => [])) {
    try {
      if ((await stat(path)).mtimeMs < cutoff) await rm(path);
    } catch {}
  }
}

async function compressCached({
  cacheDirectory,
  compress,
  format,
  key,
  stats,
}) {
  const path =
    cacheDirectory && join(cacheDirectory, key.slice(0, 2), `${key}.${format}`);
  const cached = path && (await readCached(path));
  if (cached) return cached;
  stats.compressed += 1;
  const payload = await compress();
  if (path) await writeCached(path, payload);
  return payload;
}

async function writeIfSmaller(args) {
  if (args.compressed.length >= args.rawLength) {
    return false;
  }
  await writeFile(args.outputPath, args.compressed);
  return true;
}

async function compressFile(filePath, cacheDirectory, stats) {
  const body = await readFile(filePath);
  const key = createHash("sha256")
    .update(
      `${BROTLI_QUALITY} ${GZIP_LEVEL} ${process.versions.brotli} ${process.versions.zlib}\n`,
    )
    .update(body)
    .digest("hex");
  const entry = { cacheDirectory, key, stats };
  const [brotli, gzipped] = await Promise.all([
    compressCached({
      ...entry,
      format: "br",
      compress: () =>
        compressBrotli(body, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
        }),
    }),
    compressCached({
      ...entry,
      format: "gz",
      compress: () => compressGzip(body, { level: GZIP_LEVEL }),
    }),
  ]);
  const [wroteBrotli, wroteGzip] = await Promise.all([
    writeIfSmaller({
      compressed: brotli,
      outputPath: `${filePath}.br`,
      rawLength: body.length,
    }),
    writeIfSmaller({
      compressed: gzipped,
      outputPath: `${filePath}.gz`,
      rawLength: body.length,
    }),
  ]);
  return {
    brotliFiles: wroteBrotli ? 1 : 0,
    gzipFiles: wroteGzip ? 1 : 0,
  };
}

async function precompressDirectory(args) {
  const candidateFiles = [];
  for (const filePath of await walkFiles(args.distDir)) {
    if (!shouldPrecompress(filePath)) {
      continue;
    }
    const fileStat = await stat(filePath);
    if (fileStat.isFile() && fileStat.size >= MIN_COMPRESS_BYTES) {
      candidateFiles.push(filePath);
    }
  }

  const stats = { compressed: 0 };
  let nextFileIndex = 0;
  let brotliFiles = 0;
  let gzipFiles = 0;
  const workerCount = Math.min(
    args.concurrency ?? DEFAULT_COMPRESSION_CONCURRENCY,
    candidateFiles.length,
  );
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextFileIndex < candidateFiles.length) {
      const filePath = candidateFiles[nextFileIndex];
      nextFileIndex += 1;
      const result = await compressFile(filePath, args.cacheDirectory, stats);
      brotliFiles += result.brotliFiles;
      gzipFiles += result.gzipFiles;
    }
  });
  await Promise.all(workers);

  if (args.cacheDirectory && stats.compressed > 0) {
    await pruneCache(args.cacheDirectory);
  }

  return {
    brotliFiles,
    compressed: stats.compressed,
    gzipFiles,
    sourceFiles: candidateFiles.length,
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    usage();
    return;
  }
  if (args.length > 1) {
    usage();
    process.exitCode = 1;
    return;
  }

  const distDir = resolve(args[0] ?? DEFAULT_DIST_DIR);
  if (!existsSync(distDir)) {
    console.error(
      `Missing ${distDir}. Run: pnpm exec turbo run build --filter=@bb/app`,
    );
    process.exitCode = 1;
    return;
  }

  const cacheDirectory =
    process.env.BB_PRECOMPRESS_CACHE_DIR ?? (await defaultCacheDirectory());
  const result = await precompressDirectory({ cacheDirectory, distDir });
  console.log(
    `precompressed ${result.sourceFiles} files (${result.brotliFiles} br, ${result.gzipFiles} gzip) in ${distDir}, ${result.compressed} compressions new`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
