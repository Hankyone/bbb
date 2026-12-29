import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fork } from "node:child_process";
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";
import { afterEach, beforeEach, expect, it } from "vitest";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bb-compile-cache-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function readCompiledFiles(artifactDirectory: string, waitMs: number) {
  await mkdir(artifactDirectory);
  const artifact = join(artifactDirectory, "host.mjs");
  await writeFile(
    artifact,
    `export const values = [${"() => 1,".repeat(2_000)}];\nprocess.send("loaded");\nsetInterval(() => {}, 1_000);\n`,
  );
  const helper = pathToFileURL(
    join(import.meta.dirname, "../src/compile-cache.ts"),
  ).href;
  const entry = join(directory, "entry.mjs");
  await writeFile(
    entry,
    `import { enableArtifactCompileCache } from ${JSON.stringify(helper)};\nenableArtifactCompileCache(process.argv[2]);\nawait import(${JSON.stringify(pathToFileURL(artifact).href)});\n`,
  );
  const child = fork(entry, [artifact], { execArgv: [] });
  try {
    const [message] = await once(child, "message");
    expect(message).toBe("loaded");
    const deadline = Date.now() + waitMs;
    let names: string[] = [];
    while (names.length < 2 && Date.now() < deadline) {
      await setTimeout(100);
      names = await readdir(join(artifactDirectory, "compile-cache"), {
        recursive: true,
      }).catch(() => []);
    }
    return names;
  } finally {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
}

it("keeps compiled code beside a stored artifact even when the worker is killed", async () => {
  const names = await readCompiledFiles(
    join(directory, "a".repeat(64)),
    10_000,
  );
  expect(names.length).toBeGreaterThan(1);
});

it("writes nothing beside code that runs from a source or package folder", async () => {
  expect(await readCompiledFiles(join(directory, "bridge"), 3_500)).toEqual([]);
});
