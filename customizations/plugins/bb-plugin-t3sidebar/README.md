# T3 Sidebar

An inbox-style replacement for bb's sidebar thread list, and the reference
example for `app.slots.experimental_threadList`.

This plugin started as an example in the BB repository. Install its public
release from GitHub:

```sh
bb plugin install git:https://github.com/SawyerHood/bb-plugin-t3sidebar.git@^0.1.0
```

Turn it on in **Settings → Appearance → Sidebar**. bb's own list stays the
default, and comes back the moment you switch away or disable this plugin.

The plugin replaces the scrolling list only. bb's navigation rail, New-thread
button, search field, and footer stay exactly where they are. The list filters
by the host's search and adds compact project buttons and an Always on tab.

## Project and Always on filters

Projects with active threads appear automatically in BB's project order, using
the same project icons as the thread cards. Each button shows its thread count,
including child threads. Click a project to filter the list; click it again to
show all projects. When its last active thread is parked, the button disappears
and its project filter clears.

The border carries activity: a continuous rotating glow for working threads,
a thicker steady border for finished unread replies, red for errors, and amber
for input requests. These states combine, so a project can show finished replies
and ongoing work together. Selection changes the background independently.
Hover a project for the full status counts.

Put dormant projects away with **Put away in Others** on a project button.
They collapse into one **Others** tile at the end of the grid, which shows how
many projects it holds and still glows when one of them has work, a finished
reply, an error, or a question. Click Others for a small menu of those
projects with their thread counts; pick one to see its threads, and the tile
takes that project's icon until you clear it. The menu's **Bring back** returns
a project to the grid. With no project selected, the list hides their
quiet threads but keeps any that are working, unread, or waiting for you.
Putting a project away only
tidies this sidebar: it is a synced sidebar preference, separate from the
project's Hidden setting on the Projects board, and the project stays in the
new-thread picker.

Personal threads can be filed into groups. Right-click a Personal thread and
choose **Add to group…** to pick a group, name a new one, or remove it from
its group. The card then shows the group as a small tag beside the project
name. Select Personal and a row of chips appears under the grid (All,
each group with its count, and `*` for ungrouped threads); pick one to narrow the list. Groups
are BB's thread sections, so agents can file threads with
`bb thread update <id> --section <section-id>` and manage groups with
`bb thread section`.

Right-click a project button for **New thread**, **Set icon…**, **Put away in
Others**, **Project settings**, and the project filter action. Set icon offers emoji shortcuts,
a custom emoji input, and icons from BB's existing Hugeicons library. **Use
automatic icon** restores discovery from the project files, which are read on
the machine that holds the project's default source. While that machine is
offline the project shows its fallback icon and is checked again after about a
minute. Choices persist
on this BB server and update connected clients, thread cards, and the project
picker without a restart.

Personal threads use BB's built-in Personal bucket. Its pin supports filtering,
activity counts, New thread, and custom icons. It omits Project settings because
Personal has no regular project settings page; **Use default icon** restores its
fallback icon without looking for a project folder.

**All / Always on** tabs filter within the selected project, or across all
projects when none is selected. Always on shows only threads that have an
Always on listener, including paused ones, read from the Always on plugin every
15 seconds; its Snoozed and Settled shelves hold only those threads too. The tab
counts active threads, like All. Project badges and borders keep showing
activity across all projects regardless of the selected tab or search text.

## Retitle

The pencil button beside the sort toggle renames every visible thread at once:
pinned and inbox cards, plus the Snoozed and Settled shelves when they are
expanded. Each thread gets an emoji and a name for the work in its latest
messages; early work in a long thread is ignored.
Right-click a card and choose **Retitle** for just that thread. Names come from
the AI service chosen for **Thread retitles** in **Settings → AI services**.
The lock beside **Retitle** freezes a thread's title: the pencil button skips
it until you unlock it (`bb t3-sidebar freeze|unfreeze <thread-id>...`).

## The idea

**Newest** sorts by thread creation time. **Last finished** sorts by when replies
finished, with failed runs using their failure time and threads without a finished
run using their creation time. **Needs me** puts threads that need you first and
done ones last, using the state on each card and its child threads. Pick one from
the sort menu. Opening, marking read,
or renaming a thread does not move it up the list.

Three shelves:

- **Inbox** — three-line cards: project and the age since the reply finished,
  then the title, then what the thread needs, the pull-request number, and the
  agent glyph. Pinned threads sit above.

  The last line is a mark and a short phrase. What bb knows for certain comes
  first: working (with workflow and agent counts), failed, or a pending
  question. Otherwise it is the state the Recap plugin stored with the latest
  recap, such as "Which date format?", and it clears as soon as a message is
  sent. Each state has its own shape, so none relies on colour: a filled dot
  for needs you, a ring for something to review, a clock for waiting, a check
  for done, and a cross for failed. While a thread works, moving dots take the
  corner instead of its age. Only needs you uses
  the attention colour, and done threads are quieter.

  Done means the recap judged that nothing is left. An idle thread without a
  recap says Finished instead. Until you open its latest reply, a
  thread has a bold title and a coloured Done in the corner, or New when it
  needs you, so every highlighted project tile has a highlighted card. An
  unopened child has a coloured title, and its parent's line is coloured too.

  The machine or branch appears only when it differs from the project's usual
  one and fits beside the whole phrase; hover a card to see it anyway.

- **Snoozed** — hidden until a wake time you chose. A snoozed thread comes
  back early if it starts working or asks you something.
- **Settled** — bb's archive, collapsed to one line each. The most recent 30
  stay on the shelf until they age off. Archive in the built-in sidebar and it
  shows up here; settle here and it is archived there.

For anything older, the **Archive** button beside the sort toggle switches the
list to every archived thread of the selected project (or all projects),
newest first. It loads 50 at a time as you scroll, and search covers what has
loaded. Hover a row and click its return arrow, or use **Unarchive** in its
menu, to bring a thread back. Click Archive again to return to the inbox.

## Child threads

A parent's card sums up its child threads on one line, such as "1 needs you,
6 working, 2 done". Click the arrow to open or close them; the rest of the line opens the parent, like the rest of its card. Each parent keeps its
own setting. Children are listed by need: needs you, failed, to review, working,
waiting, done. Threads nested deeper are listed with them. A long list shows the
first few and one line for the rest, but always shows children that need you or
failed, and the one you have open. The summary counts finished and done children
together as done, and leaves off its last counts when they do not fit. An orphan, a child whose parent is deleted, stays in the list.

## What it demonstrates

| Plugin API                                         | Used for                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `experimental_threadList`                          | the sidebar's scrolling list (bb keeps the rail, New-thread button, search, and footer) |
| `experimental_threadHeaderAction` (legacy)         | the hidden anchor that puts the project icon in the thread title                        |
| `experimental_useSidebarThreads`                   | live threads and projects, from the host's own cache                                    |
| `useBbNavigate`                                    | open, open-in-split, new thread                                                         |
| `useSdk().threads`                                 | mark read or unread, pin or unpin                                                       |
| `experimental_useThreadActions`                    | bb's own Archive and Delete actions, with their confirmations                           |
| `experimental_useSidebarThreadSplit`               | dragging a card out to a split pane                                                     |
| `experimental_useSidebarThreadPullRequest`         | the `#412` badge, coloured by bb's attention state                                      |
| `@radix-ui/react-context-menu` (shimmed)           | this plugin's own right-click menu                                                      |
| `bb.storage.database()` + `bb.rpc` + `bb.realtime` | the settled/snoozed store                                                               |

Status glyphs and the right-click menu are both this plugin's own: `indicator`
arrives as data, and each menu item is one navigation, SDK, or thread-action
call. Choosing them is the point of a replaced sidebar. Archive and Delete run
bb's own `bb--core/archive` and `bb--core/delete` thread actions, so BB shows
its confirmation dialogs rather than a plugin archiving or deleting a subtree
silently.
The small icon components also live in this example. Thread menus use BB's
shared responsive picker primitives.

The project-icon anchor stays on the legacy `experimental_threadHeaderAction`
slot. SDK 0.6.92 dropped it from the typings in favour of header thread
actions, which are label-only buttons and cannot carry a hidden anchor. BB
still renders the legacy slot, and the plugin build warns about it.

## Where the lifecycle lives

Settled and snoozed are different kinds of parking. **Settled is bb's archive
flag** — the same bit the built-in sidebar uses — so switching between the two
lists keeps them in sync: settle here, and it is archived there; archive there,
and it lands on Settled here. The shelf keeps the most recent 30 so parked work
stays reachable until it ages off the bottom. Snooze is this plugin's own
timer, stored in its SQLite database.

One rule matters more than the rest: **a thread that is working can never be
parked.** bb has more kinds of live work than a session status — workflows,
background agents, background commands, plan mode, goals — and every one of
them blocks parking and wakes a parked thread. Hiding running work is the one
failure this feature cannot afford. See `canPark` in `src/lifecycle.ts`.

## BB 0.43 private-build integration

The T3/BB footer switch now uses BB's server-backed sidebar preference. T3's
project and Always on filters, Snoozed and Settled shelf expansion, and child-thread
expansion also persist on the server and update across connected clients.
Change project order in Settings → Projects.

Drag a card onto another thread and pause until its outline appears to make it
a child. Leaving the sidebar keeps BB's existing drag-to-split gesture. Touch
scrolling is unchanged. Use the row menu's **Move thread…** action to search for
a parent with the keyboard or on mobile, or return a child to the inbox. The
parent's section is inherited and the moved child is unpinned. BB validates
parent relationships, including cycle prevention. T3 keeps its flat inbox and
fixed creation order; children remain accessible from their parent's card.

Drag a card or a nested thread onto a project button to move it to that
project, along with its sub-threads and their workspaces; a nested thread leaves
its parent. Drop it on **Others** to search every project, including put-away
ones and those without active threads. BB refuses the move when the thread works
in a folder it shares with threads that stay, which is usual for threads in a
project's main folder. Agents use `bb thread move <id> --project <project-id>`.

Agent surfaces use the same operations:

```sh
bb t3-sidebar preferences
bb t3-sidebar preferences '{"key":"showSettled","value":true}'
bb t3-sidebar preferences '{"key":"activityFilter","value":"always-on"}'
bb t3-sidebar preferences '{"key":"activityFilter","value":"all"}'
bb t3-sidebar preferences '{"key":"threadExpanded","threadId":"thr_example","value":true}'
bb t3-sidebar move thr_child thr_parent
bb t3-sidebar move thr_child none
bb t3-sidebar icon proj_example
bb t3-sidebar icon proj_example '{"type":"emoji","value":"🤖"}'
bb t3-sidebar icon proj_example '{"type":"icon","name":"Bot"}'
bb t3-sidebar icon proj_example reset
```

The plugin SDK RPC contract exposes `getPreferences`, `setPreference`, and
`moveThread`. `setPreference` takes the same change object shown above.
`activityFilter` accepts `all` (default) or `always-on`; a saved value from the
retired Attention, Working, and Done tabs reads as `all`.
`showSnoozed` and `showSettled` default to false. These preferences are shared by
clients of this BB server; a change shows immediately on the clicking client and
reaches the others in the saved-change broadcast. The selected project is not a
synced preference: each browser or app remembers its own in local storage, starts
on all projects when it has no saved choice, and is changed by clicking a project
button. A move returns success only after the server accepts it.

`getProjectIconChoice({ projectId })` reads the saved choice, and
`setProjectIcon({ projectId, icon })` writes the same choice JSON as the CLI.
Pass `icon: null` to restore automatic discovery. Both return `{ icon }`;
`getProjectIcon` returns the rendered icon, including any saved override.
Available library names: `Folder`, `Terminal`, `Code`, `Bot`, `Workflow`,
`Target`, `Bug`, `Tools`, `Brain`, `Globe`, `Cloud`, `Book`, `Chart`, `Coffee`,
`Layers`, `Star`, `Security`, and `Phone`.
