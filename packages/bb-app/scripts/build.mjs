import { access } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { copyDirectory } from "../../../scripts/build-utils.mjs";

const execFileAsync = promisify(execFile);
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(scriptsDir, "..");
const workspaceRoot = resolve(packageRoot, "..", "..");

async function assertPathExists(pathToCheck, label) {
  try {
    await access(pathToCheck);
  } catch {
    throw new Error(
      `Missing ${label} at ${pathToCheck}. Build @bb/app, @bb/server, and @bb/host-daemon before packaging bb-app.`,
    );
  }
}

async function copyBuildOutput({ from, keep, label, to }) {
  await assertPathExists(from, label);
  await copyDirectory({ from, keep, to });
}

await assertPathExists(
  resolve(packageRoot, "dist", "bb-app.js"),
  "bb-app's own dist (the build:dist script)",
);
await copyBuildOutput({
  from: resolve(workspaceRoot, "apps", "app", "dist"),
  label: "@bb/app dist",
  to: resolve(packageRoot, "app", "dist"),
});
await copyBuildOutput({
  from: resolve(workspaceRoot, "apps", "server", "dist"),
  keep: ["builtin-plugins"],
  label: "@bb/server dist",
  to: resolve(packageRoot, "server", "dist"),
});
await copyBuildOutput({
  from: resolve(workspaceRoot, "packages", "bundled-plugins", "dist"),
  label: "@bb/bundled-plugins dist",
  to: resolve(packageRoot, "server", "dist", "builtin-plugins"),
});
await copyBuildOutput({
  from: resolve(workspaceRoot, "apps", "host-daemon", "dist"),
  label: "@bb/host-daemon dist",
  to: resolve(packageRoot, "host-daemon", "dist"),
});
// The bb CLI is code-split into host-daemon/dist/bb-chunks. A turbo cache hit
// restores apps/host-daemon/dist without clearing it first, so the copy can
// carry an earlier build's hashed chunks; ship only the ones `bb` reaches.
await assertPathExists(
  resolve(packageRoot, "host-daemon", "dist", "bb-chunks"),
  "bundled bb CLI chunks",
);
const pruneRun = await execFileAsync(
  "node",
  [resolve(packageRoot, "dist", "prune-bb-chunks.mjs")],
  { cwd: packageRoot },
);
process.stderr.write(pruneRun.stderr);

process.stdout.write("bb-app: built package assets\n");
