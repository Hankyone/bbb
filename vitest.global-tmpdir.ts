import { appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { experimental_sandboxTempDir } from "./packages/plugin-sdk/src/testing/vitest-global-setup.js";
import { killProcessesReferencingPath } from "./packages/test-helpers/src/process-sweep.js";

const WINDOWS_BUILD_TEMP = "bb-build";
const WINDOWS_TEMP_ENV = ["TEMP", "TMP"] as const;

function moveWindowsTempToBuildFolder(): () => void {
  const parent = tmpdir();
  const name = basename(parent);
  if (
    process.platform !== "win32" ||
    name === WINDOWS_BUILD_TEMP ||
    name.startsWith("bb-vt-")
  ) {
    return () => {};
  }
  const buildTemp = join(parent, WINDOWS_BUILD_TEMP);
  mkdirSync(buildTemp, { recursive: true });
  const previous = new Map(
    WINDOWS_TEMP_ENV.map((key) => [key, process.env[key]]),
  );
  for (const key of WINDOWS_TEMP_ENV) process.env[key] = buildTemp;
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

export default function setup(): () => Promise<void> {
  const restoreWindowsTemp = moveWindowsTempToBuildFolder();
  const teardown = experimental_sandboxTempDir({
    beforeRemove: killProcessesReferencingPath,
  });
  const gitConfig = process.env.GIT_CONFIG_GLOBAL;
  if (process.platform === "win32" && gitConfig !== undefined) {
    appendFileSync(gitConfig, "[core]\n\tlongpaths = true\n");
  }
  return async () => {
    try {
      await teardown();
    } finally {
      restoreWindowsTemp();
    }
  };
}
