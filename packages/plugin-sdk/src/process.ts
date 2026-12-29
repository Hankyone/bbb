/** Host-local executable discovery and child environments shared with core. */
export { hostToolchain as experimental_hostToolchain } from "@bb/process-utils";

/** Spawn with refreshed executable discovery, PATH, and Windows shim handling. */
export {
  spawnHostProcess as experimental_spawnHostProcess,
  forkHostProcess as experimental_forkHostProcess,
  execHostFile as experimental_execHostFile,
  execHostFileCallback as experimental_execHostFileCallback,
} from "@bb/process-utils";

/**
 * Find and stop every process a Windows Git Bash script started. Look the group
 * up right after the spawn: it cannot be found once the first bash has exited.
 */
export {
  findGitBashProcessGroup as experimental_findGitBashProcessGroup,
  stopGitBashProcessGroup as experimental_stopGitBashProcessGroup,
} from "@bb/process-utils";
