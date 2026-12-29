---
name: pi-provider
description: "Covers editing sent messages, compacting context, and long-running Bash commands on Pi threads. Use when doing one of these, or when one fails."
---

# Pi provider

- `bb thread edit-message` edits and reruns an eligible user message.
- `bb thread compact` compacts an idle or errored thread.

Inspect the thread first with `bb thread show <thread-id> --json`. The operation
is done only once the provider confirms it.

Models and execution options depend on the machine: read them with
`bb provider models` for the host that runs the thread.

## Long Bash commands

Pi's Bash tool runs commands in bb terminals. It waits at most 30 seconds, then
returns the terminal ID and an output file while the command keeps running.
`timeout` shortens that wait; it doesn't stop the command. A running result is
not a successful exit.

- When the command finishes, bb sends Pi its exit code and the end of its output,
  and starts a turn if Pi is idle. Don't poll, and don't run it again. Read the
  output file for progress.
- `bb terminal close <id>` stops a command and sends no message.
- Stopping the thread leaves the command running but cancels its message. Check it
  with `bb terminal show <id> --json`.
- Commands survive a Pi session restart. Archiving the thread or stopping its
  host closes them. The terminals also appear in the thread's terminal panel and
  in `sdk.terminals`.
