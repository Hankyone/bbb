# Project board

The large Projects list on New thread has a star and clock beside every project.
Click the star or right-click anywhere in a row to choose No star, One star,
Two stars, or Hidden directly. The menu also opens recent threads, starts a
new thread, and archives or deletes the project. Two-star
projects sort first, followed by one-star projects, then the rest.

Hidden projects leave the board's list and the new-thread project picker,
keeping their shared priority and threads. Show hidden lists them in their own
section under the board; select any star tier to restore a project. Hidden is a
project setting on the server (`bb project update <id> --hidden`), so it
survives reloads. Personal can be hidden or shown, but cannot receive stars.

Every machine that holds a project gets its own column, headed by its name and
platform logo, in the same position on every row. Machines that were removed
from bb get no column. The last column is GitHub (or Remote when some projects
use another host): how long ago the remote branch last changed, linked to the
repository, with the latest commit subject on hover.

A machine cell is `✓` when that copy matches the remote, `local only` when it
has no remote, or a button that brings it up to date:

- **Commit +lines −lines** stages every change, commits with a
  subject, then pushes (pulling first if the remote moved on).
- **Push ↑n** pushes commits the remote lacks.
- **Pull ↓n** fast-forwards to commits pushed elsewhere.
- **Publish** pushes a branch the remote does not have yet and tracks it.
- **Merge ↑n ↓n** appears when both sides have new commits. It merges the remote
  into that copy and pushes. If files conflict it backs out, leaving the copy
  exactly as it was, and says so.

A branch other than `main` or `master` appears beside the cell. Hover a cell for
its path, branch, and what its button does.

The line above the table summarises what needs syncing. **Only these** filters to
those rows, the refresh button fetches from the remote on every machine, and the
board rechecks every minute (fetching at most every five minutes, and right
after another machine pushes). **Sync N** above a machine column brings every
visible project on that machine up to date; **Sync all** does every machine,
pushing first and then pulling the pushed work onto the others. Both show what
they will do and ask before starting, skip hidden projects and copies that need
a merge, and list each project's result.

Archive project archives every thread in the project and hides it. Nothing is
deleted, neither threads nor folders. Show hidden reveals the project; select a
star tier to bring it back. Its threads stay archived until restored one by one.

Delete project permanently deletes the project and all its threads from bb, and
the dialog says so. It checks every machine first. It refuses while any copy has
uncommitted files, unpushed commits on any branch, or stashes, and it never
trashes a home or top-level folder or a folder holding another project. Folders
without Git or a remote are allowed, with a warning that the Trash holds the only
copy. Confirming moves each folder to that machine's Trash or Recycle Bin, then
deletes the project and its threads from bb. The remote repository stays. If a
folder cannot be moved, the project stays so you can retry.

Git work, icons, and trashing run on the machine that holds each folder. The
list appears at once with the last known Git state, then fills in fresh details
from one inspection call per machine. Git state and icons are cached in the
plugin's own database, so they survive restarts, and icons load separately for
each row. While a machine is offline, its cells show the last known state marked
offline, and its actions wait until it reconnects.

The board also hands each copy's Git state to bb. New thread starts a project
on the machine where you last started a thread in it, but never on a copy that
needs a pull while another one does not. Without threads, unpushed work or local
changes come first, then an up-to-date copy.
Plugins and scripts read the same order with `sdk.projects.hostRankings()`.

Click the clock to expand the five most recently updated threads, including
archived threads. Click a thread title to open it. Closing and reopening the
list fetches the latest threads again.

Agents use the same underlying data:

```sh
bb project update <project-id> --priority 2
bb thread list --project <project-id> --sort recent --limit 5
bb project-board list
bb project-board priority <project-id> 2
bb project-board hide <project-id>
bb project-board show <project-id>
bb project-board recent <project-id>
bb project-board sync <project-id> [machine-id] [--merge]
bb project-board sync-all [machine-id]
bb project-board removal <project-id>
bb project-board archive <project-id>
bb project-board delete <project-id>
```

```ts
await bb.sdk.projects.update({ projectId, priority: 2 });
await bb.sdk.threads.list({ projectId, sort: "recent", limit: 5 });
await bb.sdk.plugins.callRpc({ pluginId: "project-board", method: "setHidden", input: { projectId, hidden: true }, outputSchema: projectBoardRpcContract.setHidden.output });
```

The typed contract in `lib/contract.ts` exposes `list`, `refresh`, `icon`,
`setPriority`, `setHidden`, `recentThreads`, `sync`, `archive`, `removalPlan`, and
`remove`.
`list` answers from cached Git state without contacting machines (`git:
"unknown"` until a location is first inspected), plus every machine with its
platform and connection; `refresh` (`fetch: true` forces a fetch) inspects
every machine and returns per-machine `locations` by project id; `icon` returns one
project's icon as a data URI. The CLI `list` combines `list` and `refresh`.
Board `setPriority` also unhides the project; the core project-priority update
leaves board visibility unchanged. `sync` takes an optional `hostId` (without it, every online machine)
and `merge`; it returns the steps it ran and any error. `sync-all` is
CLI-only and never merges. `removalPlan` reports each
folder's backup status without changing anything, and `remove` re-checks
before trashing. `archive` returns how many threads it archived.

Build with `pnpm exec turbo run build --filter=bb-plugin-project-board`, then
run `bb plugin reload project-board` and `bb refresh` to update the live UI.
