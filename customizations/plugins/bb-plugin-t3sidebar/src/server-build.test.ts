import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";

const temporaryDirectories: string[] = [];
const bbVersion = (
  JSON.parse(
    await readFile(
      join(import.meta.dirname, "../../../../apps/desktop/package.json"),
      "utf8",
    ),
  ) as { version: string }
).version;

afterAll(async () => {
  await Promise.all(
    temporaryDirectories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

it("builds both private icon plugins within the runtime source boundary", async () => {
  const outputRoot = await mkdtemp(join(tmpdir(), "bb-private-icon-build-"));
  temporaryDirectories.push(outputRoot);
  const toolchain = await resolvePluginBuildToolchain(
    join(tmpdir(), "bb-private-icon-toolchain-unused"),
  );
  const pluginsRoot = join(import.meta.dirname, "../..");

  for (const plugin of ["bb-plugin-project-board", "bb-plugin-t3sidebar"]) {
    const result = await buildPluginServer(
      join(pluginsRoot, plugin),
      bbVersion,
      toolchain,
      {
        outDir: join(outputRoot, plugin),
        format: "cjs",
        externalizeSourceOutsideRoot: true,
        preserveSourceModuleLocation: true,
      },
    );
    expect((await readFile(result.jsPath, "utf8")).length).toBeGreaterThan(0);
  }
}, 30_000);
