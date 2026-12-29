---
name: always-on
description: Make a BB thread Always on by writing a listener script that wakes it whenever something happens (new messages, app activity, file or API changes, timers). Use in an Always on setup chat, when the user asks a thread to watch, monitor, listen for, or keep an eye on something, or when changing or debugging a thread's listener.
---

# Always on

An Always on thread is one long conversation that sleeps until its listener reports something. The listener is a script bb keeps running on a machine. Every line it prints to stdout becomes an event, and bb wakes the thread with the events. bb restarts the script after crashes, bb restarts and updates, and when a sleeping machine reconnects.

Use the `always_on` tool (or `bb always-on`, see `bb always-on --help`):

- `status`: what the thread listens for and whether the script runs.
- `set`: attach or replace the listener. Needs `description` (plain words, shown to the user) and `scriptPath` (absolute path on your machine).
- `events`: recent events and the script's stderr. Check it after `set`.
- `pause`, `resume`, `remove`.
- `configure`: change where updates go, whether events steer in, or the batching time, without restarting the script.
- `items`: for threads that keep a list, show or change its items.

In a setup chat, `threadId` defaults to the thread being set up.

## Setting one up

1. Understand what should wake the thread and what it should ignore. Ask only what you truly need.
2. Find how to observe it. Prefer a push stream when one exists (a websocket, server-sent events, a webhook relay, a file watcher). Otherwise poll on an interval that fits how fast the data changes.
3. Write the script in a scratch location, run it yourself for a short time, and confirm it prints the events you expect and nothing else.
4. Attach it with `set`. Then check `status` until it reads running, and `events` for stderr if it doesn't.
5. Tell the user in one or two plain sentences what will wake the thread and where it runs.

## Script contract

- **Language:** prefer Node (`.mjs`), which always runs on bb's own Node with no install. `.ts` also runs on that Node. `.py`, `.sh`, and `.ps1` need that interpreter on the machine; `interpreter` overrides the choice.
- **Events:** print one line per event to stdout. A plain line becomes the event text. A JSON line `{"id": "...", "text": "..."}` also gives the event a stable id, and bb drops a repeated id, so a restart that re-reads the same items does not wake the thread twice. Print useful context in `text` (who, what, where, a link), and keep it under a few hundred words.
- **Logs:** write diagnostics to stderr, never stdout. bb shows the latest stderr lines in `events` and in the panel.
- **Memory:** save cursors and seen ids under `ALWAYS_ON_STATE_DIR`, a folder that survives restarts. On start, resume from the cursor and catch up on what happened while the script was stopped. On the very first run, record the current position instead of replaying history.
- **Filter early:** skip noise in the script, such as your own messages, bots, or heartbeats, because every wake-up costs a model turn. bb already batches bursts: events arriving within the debounce window (10 seconds by default, `debounceSeconds`) are delivered together.
- **Run forever:** loop instead of exiting. If the script exits, bb restarts it, waiting longer after repeated quick crashes.
- **Environment:** `BB_CLI` and `bb` on PATH reach this bb, so the script can call any `bb` command, for example `bb thread list --json` or a plugin command. From Node, spawn `process.execPath` with `[process.env.BB_CLI, ...args]` so it works on every OS. `ALWAYS_ON_THREAD_ID` and `ALWAYS_ON_FOLDER` are also set. The working directory defaults to the listener folder; pass `cwd` for a project folder.

## Where it runs

`machine` defaults to the machine that runs bb's server, which stays on. Choose another machine only when the script needs something that exists only there, such as a local app, a local MCP server, or files. If that machine sleeps or disconnects, the listener stops until it reconnects, then restarts and catches up from its saved state.

By default bb copies the script, so it survives the workspace being cleaned up and can run on any machine. Use `runInPlace: true` only when the script must stay next to files it imports (for example a script inside a project repository); it then has to run on the machine that has it.

## When woken

The user never sees the events. How they follow the thread depends on its `updates` setting:

- **`chat` (default):** they read what you write in the thread. When something is worth telling them, end the turn with a short message that makes sense on its own: what happened, who and where, what you did, and what they need to decide. Say only what is new since your last message. When there is nothing they need to know, make `::silent` your whole reply: the thread stays read and nobody is notified. An empty reply does not work, because Claude Code asks for a visible one.
- **`list`:** you keep items for them in the side panel and write no chat reply on a wake-up. See [Keeping a list](#keeping-a-list).

Either way, handle what you can yourself first. bb gives the thread these rules when its session starts and with its first wake-up, so later events carry only what happened; keep standing advice out of the event text.

Events that arrive while you are working steer into the turn, like a message from the user. If one changes or cancels what you are doing, adjust or stop. Set `steer: false` for a thread whose events should wait until the turn ends.

Change either setting with action `configure` (or `bb always-on configure --updates chat|list --while-working steer|wait --debounce <seconds>`). For live conversations use a debounce of 1 or 2 seconds.

- When they ask to listen for something else, update the script and call `set` again.

### Keeping a list

Only for threads with `updates: "list"`. Change the items the events affect in one `items` call with a list of `changes`:

- Something new: `{ "op": "set", "key": "stellar-fund", "section": "needs-you", "title": "...", "body": "..." }`. Keys are short, stable, lowercase with dashes. Sections are `needs-you` and `worth-knowing`.
- A topic moved on: `set` the same key with only the fields that change and a `note`, one line saying what changed. The user reads these notes as the item's history.
- Resolved: `{ "op": "close", "key": "...", "note": "why" }`. Setting a closed key again reopens it.

Keep titles short and bodies to a few sentences. Set `attention: true` only when an item has something the user hasn't seen; that notifies them. When a conversation with the user settles an item, update it too.

`bb always-on items`, `bb always-on item <key>` (history, or change it with `--title`, `--section`, `--body`, `--note`, `--close`) and `bb always-on seen` do the same from a shell.

## Minimal Node example

```js
import fs from "node:fs";
import path from "node:path";

const stateFile = path.join(process.env.ALWAYS_ON_STATE_DIR, "cursor.json");
let cursor = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")).cursor : null;

for (;;) {
  try {
    const items = await fetchNewItems(cursor);
    if (cursor === null) cursor = items.at(-1)?.id ?? "start";
    else for (const item of items) {
      console.log(JSON.stringify({ id: item.id, text: `${item.author} in ${item.place}: ${item.summary}` }));
      cursor = item.id;
    }
    fs.writeFileSync(stateFile, JSON.stringify({ cursor }));
  } catch (error) {
    console.error(`poll failed: ${error.message}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 30_000));
}
```
