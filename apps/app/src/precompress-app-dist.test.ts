import { execFile } from "node:child_process";
import { brotliDecompress, gunzip } from "node:zlib";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const decompressBrotli = promisify(brotliDecompress);
const decompressGzip = promisify(gunzip);
const scriptPath = resolve(
  import.meta.dirname,
  "../../../scripts/precompress-app-dist.mjs",
);

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("app asset precompression", () => {
  it("writes valid Brotli and gzip sidecars only for eligible assets", async () => {
    const distDir = await mkdtemp(resolve(tmpdir(), "bb-precompress-test-"));
    const compressibleBody = Buffer.from("compressible bb asset\n".repeat(400));
    const assetPath = resolve(distDir, "app.js");
    const documentPath = resolve(distDir, "index.html");
    const smallPath = resolve(distDir, "small.js");
    const binaryPath = resolve(distDir, "image.png");
    await Promise.all([
      writeFile(assetPath, compressibleBody),
      writeFile(documentPath, compressibleBody),
      writeFile(smallPath, "small"),
      writeFile(binaryPath, compressibleBody),
    ]);

    const { stdout } = await execFileAsync(process.execPath, [
      scriptPath,
      distDir,
    ]);

    expect(stdout).toContain("precompressed 2 files (2 br, 2 gzip)");
    await expect(
      decompressBrotli(await readFile(`${assetPath}.br`)),
    ).resolves.toEqual(compressibleBody);
    await expect(
      decompressGzip(await readFile(`${assetPath}.gz`)),
    ).resolves.toEqual(compressibleBody);
    await expect(
      decompressBrotli(await readFile(`${documentPath}.br`)),
    ).resolves.toEqual(compressibleBody);
    await expect(pathExists(`${smallPath}.br`)).resolves.toBe(false);
    await expect(pathExists(`${binaryPath}.br`)).resolves.toBe(false);
  });

  it("reuses compressed copies of unchanged files and replaces damaged ones", async () => {
    const distDir = await mkdtemp(resolve(tmpdir(), "bb-precompress-test-"));
    const cacheDir = await mkdtemp(resolve(tmpdir(), "bb-precompress-cache-"));
    const kept = resolve(distDir, "kept.js");
    const changed = resolve(distDir, "changed.js");
    await writeFile(kept, "kept asset\n".repeat(400));
    await writeFile(changed, "first version\n".repeat(400));
    const compress = async () =>
      (
        await execFileAsync(process.execPath, [scriptPath, distDir], {
          env: { ...process.env, BB_PRECOMPRESS_CACHE_DIR: cacheDir },
        })
      ).stdout;

    expect(await compress()).toContain("4 compressions new");
    const first = await readFile(`${kept}.br`);
    expect(await compress()).toContain("0 compressions new");
    expect(await readFile(`${kept}.br`)).toEqual(first);

    const second = Buffer.from("second version\n".repeat(400));
    await writeFile(changed, second);
    expect(await compress()).toContain("2 compressions new");
    expect(await decompressBrotli(await readFile(`${changed}.br`))).toEqual(
      second,
    );

    const entries = await readdir(cacheDir, {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries.filter((item) => item.isFile())) {
      await writeFile(join(entry.parentPath, entry.name), "damaged");
    }
    expect(await compress()).toContain("4 compressions new");
    expect(await readFile(`${kept}.br`)).toEqual(first);
  });
});
