import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const checkout = resolve(process.argv[2]);
const toolchainRoot = resolve(process.argv[3]);
const { buildPluginApp, resolvePluginBuildToolchain } = await import(
  pathToFileURL(join(checkout, "packages/plugin-build/src/index.ts")).href
);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const { version } = readJson(join(checkout, "packages/bb-app/package.json"));
const toolchain = await resolvePluginBuildToolchain(toolchainRoot, {
  ignoreLocal: true,
});
const pluginsRoot = join(checkout, "customizations/plugins");
const roots = readdirSync(pluginsRoot)
  .map((name) => join(pluginsRoot, name))
  .filter((root) => existsSync(join(root, "package.json")))
  .filter((root) => readJson(join(root, "package.json")).bb?.app);
await Promise.all(
  roots.map((root) =>
    buildPluginApp(root, version, toolchain, {
      minify: true,
      hostProvidedZod: true,
    }),
  ),
);
process.stdout.write(`${roots.length} private plugins built\n`);
