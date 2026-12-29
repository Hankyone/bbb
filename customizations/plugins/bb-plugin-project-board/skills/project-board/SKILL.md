---
name: project-board
description: Manage New thread projects across machines - visibility, stars, recent threads, bringing each machine and GitHub up to date (pull, commit, merge, push, publish), archiving a project, and deleting a project with its folders.
---

# Project board

Use `bb project-board list` to read projects, including hidden entries. Each
card has `locations`, one per machine holding the project, with that copy's
branch, changes, `ahead`/`behind` counts against its upstream, whether it has a
remote, and the upstream's latest commit time and subject. Machines
fetch from the remote at most every five minutes during inspection, so
`behind` reflects commits pushed from other machines. `upstream: false` means
the branch is not on the remote.

Choose a saved star tier with `bb project-board priority <project-id> <0|1|2>`.
This also restores a hidden project. Personal has no star priority.

`bb project-board hide <project-id>` hides a project from the New thread board
and the new-thread project picker (the same as `bb project update <id>
--hidden`). `bb project-board show <project-id>` restores its saved priority.
Neither deletes projects or threads. The UI's Show hidden control lists hidden
projects in a separate section under the board, where the star menu or
right-click menu can restore them.

`bb project-board recent <project-id>` returns the five most recently updated
threads, including archived threads.

`bb project-board sync <project-id> [machine-id] [--merge]` brings a copy up to
date with the remote. It fetches, fast-forward pulls if behind, commits every
change (the subject names the files, or a model writes it when an OpenRouter key is set), then pushes, publishing a branch the
remote lacks. Without a machine it syncs every online machine and then pulls
the pushed work onto the others. A copy that is both ahead and behind fails
unless `--merge` is given; then it merges the remote and pushes, and backs out
untouched if files conflict. `bb project-board sync-all [machine-id]` syncs
every visible project that needs it, without merging. Only run these when the
user has authorized the commits and pushes involved.

`bb project-board archive <project-id>` archives every thread in the project
(including hidden threads and child threads) and hides the project from New
thread. It deletes nothing. `bb project-board show <project-id>` brings the
project back; its threads stay archived until restored individually. Prefer
archiving when the user wants a project out of the way.

`bb project-board removal <project-id>` checks every machine's folder without
changing anything. Each location reports `backed-up` (clean, every local branch
and stash on the remote), `not-backed-up` (no Git or no remote, so the Trash
holds the only copy), `unsaved-work` (uncommitted files, unpushed commits on any
branch, or stashes), `missing`, `offline`, or `protected` (a home or top-level
folder, or a folder holding another project). `canTrash` is true only when
every location is backed-up, not-backed-up, or missing.

`bb project-board delete <project-id>` moves each machine's folder to its Trash
or Recycle Bin, then permanently deletes the project and all its threads from
bb. Deleted threads cannot be restored. It refuses
while `canTrash` is false and keeps the project if any folder fails to move, so
it can be retried. The remote repository is never touched. Confirm with the
user, including that the threads will be lost, before running it.

The same actions are available through `bb.sdk.plugins.callRpc` with
`pluginId: "project-board"` and the method's `outputSchema`. The typed
`lib/contract.ts` defines `list` (empty input, cached Git state and machines), `refresh`
(`fetch`, fresh per-machine Git state by project id), `icon` (`projectId`),
`setPriority` (`projectId`, `priority`), `setHidden` (`projectId`, `hidden`),
`recentThreads` (`projectId`), `sync` (`projectId`, optional `hostId`, `merge`),
`archive` (`projectId`), `removalPlan` (`projectId`), and `remove` (`projectId`).
