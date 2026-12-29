import { enableCompileCache, flushCompileCache } from "node:module";
import { basename, dirname, join } from "node:path";

const COMPILE_CACHE_FLUSH_DELAY_MS = 2_000;
const ARTIFACT_DIGEST_PATTERN = /^[a-f0-9]{64}$/u;

export function enableArtifactCompileCache(artifactPath: string): void {
  const directory = dirname(artifactPath);
  if (
    enableCompileCache === undefined ||
    !ARTIFACT_DIGEST_PATTERN.test(basename(directory))
  ) {
    return;
  }
  enableCompileCache(join(directory, "compile-cache"));
  setTimeout(() => flushCompileCache?.(), COMPILE_CACHE_FLUSH_DELAY_MS).unref();
}
