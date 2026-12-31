---
name: t3-sidebar
description: Read or change T3 Sidebar project icons, project and Always on filters, shelf visibility, thread nesting, and bulk thread retitling.
---

# T3 Sidebar

Use `bb t3-sidebar preferences` to read the current server-backed preferences.
Change one field at a time with a JSON change object:

```sh
bb t3-sidebar preferences '{"key":"activityFilter","value":"always-on"}'
bb t3-sidebar preferences '{"key":"activityFilter","value":"all"}'
bb t3-sidebar preferences '{"key":"sortOrder","value":"active"}'
bb t3-sidebar preferences '{"key":"sortOrder","value":"newest"}'
bb t3-sidebar preferences '{"key":"sortOrder","value":"needs"}'
bb t3-sidebar preferences '{"key":"showSnoozed","value":true}'
bb t3-sidebar preferences '{"key":"showSettled","value":true}'
bb t3-sidebar preferences '{"key":"threadExpanded","threadId":"thr_example","value":true}'
```

The selected project filter is per device, not a server preference: each
browser or app keeps its own choice in local storage, a device with no saved
choice shows all projects, and the CLI and RPC cannot read or set it. Project
buttons appear automatically for projects with active threads, including child
threads, in BB's project order. Clicking a button selects that project on this
device; clicking the selected button clears it. If a window has no active
threads for the selected project, it temporarily shows all projects without
clearing the saved choice. The filter resumes when that project's active
threads are available again.

The Archive button in the filter bar is a per-window view of archived threads
for the selected project, paged as the user scrolls; it is not a preference.
Agents restore a thread with core `bb thread unarchive <id>`.

`activityFilter` accepts `all` (default) or `always-on`. Always on shows only
threads that have an Always on listener, including paused ones; the sidebar
reads them from the Always on plugin every 15 seconds. Its Snoozed and Settled
shelves hold only those threads too. Values saved by the retired Attention,
Working, and Done tabs read as `all`. Tab counts follow the project scope and
count active threads; project badges and status borders always include every
active thread regardless of search or the selected tab.

The age on a finished thread measures time since it finished.
Opening, marking read, or renaming the thread does not reset that age.
`sortOrder: "active"` selects **Last finished**, using that same saved timestamp;
the existing value is retained for saved preferences and RPC/CLI compatibility.
`sortOrder: "newest"` sorts by thread creation time. Failed runs use their failure
time, and threads without a finished run use their creation time.
`sortOrder: "needs"` selects **Needs me**: needs you, failed, to review, working,
waiting, finished, then done. A parent counts the most urgent of itself and
its child threads. A saved `archive` value from the retired Recap scoring reads as
`active`.

A card's last line shows what bb knows for certain (working, failed, a pending
question), or else the status stored with the thread's latest recap, or Finished
when it has none. Read that
status with `bb recap show <id> --json`.

Preferences are shared by connected clients and update without a reload. The
typed plugin RPC contract in `src/contract.ts` exposes `getPreferences` and
`setPreference`; the latter accepts the same change object as the CLI.

Move a thread under a parent, or return it to the inbox:

```sh
bb t3-sidebar move thr_child thr_parent
bb t3-sidebar move thr_child none
```

The equivalent RPC is `moveThread({ threadId, parentThreadId })`, with `null`
for no parent. BB validates nesting and prevents cycles. A moved child inherits
the parent's section and is unpinned.

To move a thread to another project, which the user does by dragging its card
onto a project button, run `bb thread move <id> --project <project-id>`.

Rename threads from their conversations, in parallel:

```sh
bb t3-sidebar retitle thr_one thr_two
```

Each thread gets an emoji and a name for the work in its latest messages, from
the AI service chosen for thread retitles (`bb settings ai-services set
thread-retitle <service>`). The command prints
`{ results: [{ threadId, title, error }], skippedFrozen }` and exits 1 when
any thread failed. The RPC is `retitleThreads({ threadIds })`. In the sidebar,
the pencil button beside the sort toggle retitles every visible thread, and a
thread's right-click menu has **Retitle**. For one thread, core
`bb thread retitle <id>` does the same and ignores freezing.

Freeze a title to keep it: the lock beside **Retitle** in a thread's right-click
menu toggles it, and a frozen thread's item reads **Title frozen**. Retitle
skips frozen threads and lists them in `skippedFrozen`; the pencil button's
count leaves them out.

```sh
bb t3-sidebar freeze thr_one thr_two
bb t3-sidebar unfreeze thr_one
bb t3-sidebar freeze
```

With no IDs, `freeze` prints `{ threadIds }` for every frozen thread. The RPCs
are `setTitleFrozen({ threadId, frozen })` and `listFrozenTitles()`.

**Put away in Others** on a project button collapses that project into an
**Others** tile at the end of the grid. Clicking Others opens a menu of those
projects; picking one filters to it, and the menu's **Bring back** restores it. This is a
synced sidebar preference, unrelated to the project's Hidden setting:

```sh
bb t3-sidebar preferences '{"key":"projectShelved","projectId":"proj_example","value":true}'
```

With no project
selected, the list drops their threads unless they are working, unread, or
waiting for input.

Personal threads can be filed into groups, which are core thread sections.
A grouped thread's card shows the group as a small tag beside "Personal".
With Personal selected, chips under the grid filter to All, one group, or
ungrouped threads (`*`); a Personal thread's menu has **Add to group…**. Agents file a thread
with `bb thread update <id> --section <section-id>` (or `--clear-section`) and
create groups with `bb thread section create <name>`.

Right-click a project pin for New thread, Set icon, Put away in Others,
Project settings, and the project filter action. Choose an emoji or library icon, or restore the automatic
icon discovered from the project files. The same choices are available to agents:

```sh
bb t3-sidebar icon proj_example
bb t3-sidebar icon proj_example '{"type":"emoji","value":"🤖"}'
bb t3-sidebar icon proj_example '{"type":"icon","name":"Bot"}'
bb t3-sidebar icon proj_example reset
```

An emoji choice must contain exactly one emoji. Library names are `Folder`,
`Terminal`, `Code`, `Bot`, `Workflow`, `Target`, `Bug`, `Tools`, `Brain`, `Globe`,
`Cloud`, `Book`, `Chart`, `Coffee`, `Layers`, `Star`, `Security`, and `Phone`.
RPC equivalents are `getProjectIconChoice({ projectId })` and
`setProjectIcon({ projectId, icon })`; use `icon: null` to reset. Both return
`{ icon }`. Choices persist on this BB server and update connected clients,
sidebar cards, and the project picker without restarting BB.

Personal is BB's implicit `proj_personal` bucket, with no project source folder.
Use that ID to set its icon. Personal's pin supports New thread, Set icon, and filtering;
it omits Project settings. Resetting its icon restores the default fallback.

The resolved project icon also appears on the left of a thread's header next to
the session title, on the project chip shown under the thread's composer, and on
each row of the project picker dropdown. The dropdown is capped to a fixed
height with faded scroll edges so long project lists stay a compact window.

When a project is selected, the New thread composer's project follows it — on
open and live as pinned tiles are clicked. A deliberate composer edit wins:
clearing the project with the picker's X or picking one manually is not
snapped back, because the scope is only re-applied when the scope value itself
changes.
