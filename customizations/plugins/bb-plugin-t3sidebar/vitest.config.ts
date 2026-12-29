import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../../vitest.shared";

export default defineWorkspaceTestConfig({
  test: {
    silent: "passed-only",
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "bb-plugin-t3sidebar",
      include: ["**/*.test.{ts,tsx}"],
    }),
  },
});
