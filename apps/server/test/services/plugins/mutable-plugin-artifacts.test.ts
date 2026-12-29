import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { isMutableArtifactStale } from "../../../src/services/plugins/mutable-plugin-artifacts.js";

it("rebuilds a plugin for changed source, not for a new build tool log", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "bb-stale-plugin-"));
  onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
  const files = ["src/app.tsx", ".turbo/turbo-typecheck.log", "dist/app.js"];
  for (const file of files) {
    await mkdir(join(rootDir, dirname(file)), { recursive: true });
    await writeFile(join(rootDir, file), "");
  }
  const at = (path: string, seconds: number) =>
    utimes(join(rootDir, path), seconds, seconds);
  for (const path of ["", "src", ".turbo", "dist", ...files]) {
    await at(path, 1_000);
  }

  await at(".turbo/turbo-typecheck.log", 2_000);
  expect(await isMutableArtifactStale(rootDir, "app")).toBe(false);
  await at("src/app.tsx", 2_000);
  expect(await isMutableArtifactStale(rootDir, "app")).toBe(true);
});
