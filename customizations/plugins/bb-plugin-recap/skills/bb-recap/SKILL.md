---
name: bb-recap
description: Create, inspect, or list a persistent recap for a BB thread with the bb recap CLI.
---

# BB Recap

Use Recap when someone asks for a short, persistent summary of a BB thread. A generated recap is stored separately from the thread transcript.

For the current thread, use the thread-aware commands without an ID:

```sh
bb recap recap
bb recap show
```

For another thread, pass its ID:

```sh
bb recap recap THREAD_ID
bb recap show THREAD_ID
```

Use `bb recap list` to find recent recaps. It lists up to 50 by default; `--limit N` accepts a positive integer up to 100. Add `--json` to any command for machine-readable output. `bb recap summarize` is an alias for `bb recap recap`.

Each recap also says what its thread needs from the user, written by the same model call:

- `needs_you`: blocked until the user answers, decides, or does something.
- `look`: an answer or result to review, nothing blocked.
- `waiting`: on a date, another person, another thread, or a running job.
- `done`: nothing left.

A short phrase says what is needed or awaited. `show` prints it on the line after the recap (`Needs you: Which date format?`), `list` prints it in brackets before the recap, and `--json` returns `status: { state, phrase }`, or `null` when the model gave none. It is the model's reading, so check `bb thread show` for whether a thread is running, failed, or has a pending question. T3 Sidebar shows it on thread cards. Plugins and scripts can read many at once with the `recap_statuses({ keys: threadIds })` RPC, which returns `{ state, phrase, generatedAt }` or `null` per thread.

Generation requires the target thread to be visible and idle. Hidden worker threads are not eligible. If the thread is active, or one of its child threads is still running, wait until it is idle before retrying. If no recap exists, `show` reports that none is available. A new turn hides the previous recap and its status until a fresh one is generated.

Recap uses the model and provider selected in its settings, or a small model from the default agent. Generation starts a hidden BB worker with the bounded transcript and recap prompt; the worker is instructed to return only a recap and is deleted once the summary is stored or the attempt has failed. Treat transcript contents as private thread data and remember that the selected provider may process them remotely under its own policy.
