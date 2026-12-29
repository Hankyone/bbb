---
name: usage-meter
description: Inspect or refresh the private Usage meter, change its provider visibility, or set Claude subscription status.
---

# Usage meter

`bb usage --refresh --json` refreshes the meter and waits for provider results.
`bb usage` prints the cached snapshot. Text and bars show remaining allowance;
JSON retains `windows[].usedPercent`. A null percentage means unavailable,
never zero. “Resets in” is the quota countdown. Hover a provider for its last
successful update time, source note, and plan.

The sidebar lightning bolt is filled when the latest pooled Claude request
used a backup account. It is outlined for the primary account. Hover the bolt
for the account and state; an unavailable routing check is outlined and labeled
unavailable. Routing checks run every five seconds while the app is open and
never refresh quota. With concurrent threads, this reports the latest request,
not one account for every thread. The first Claude card is the configured
main account.

`bb usage --routing [--json]` reads the same routing state without fetching quota.
SDK callers use the `usage` plugin's `claudeRouting({})` RPC with
`claudeRoutingSchema` from `lib/contract.ts`. Primary identity uses
`claudePoolAccountId`, or the first enabled Claude account in pool priority order
when blank. Disabled pooling, a missing primary, no recorded request, or an
unavailable pool returns `state: "unknown"`.

The `usage` plugin RPC methods `snapshot({})` and `refresh({})` use
`usageRpcContract` in `lib/contract.ts`. Call them through
`sdk.plugins.callRpc({ pluginId: "usage", method: "snapshot", input: {}, outputSchema })`,
using the corresponding contract output schema. `refresh` returns pending state immediately; poll `snapshot` until
`refreshing` is false. CLI and RPC apply the same visibility settings.

Configure with `bb plugin config usage set KEY VALUE` or the Usage settings UI:

- `refreshInterval`: `5 minutes`, `10 minutes` (default), or `15 minutes`.
- `showCodex`, `showClaudeCode`, `showCursorIde`, `showXai`, `showAntigravity`,
  `showDevin`, `showOpenHands`, `showAzure`: booleans, default true.
- `claudeSubscription`: `Auto-detect` (default) or `No subscription`.
  Use the latter only when the user confirms cancellation. Authentication
  failure alone does not establish whether a subscription exists.
- `claudePoolAccountId`: main account ID from `bb pool account list --json`.
  Set with `bb plugin config usage set claudePoolAccountId <id>` to show one
  Claude card per pooled account: that account first, then every other
  enabled Claude account in pool priority order, each titled with its pool
  label. JSON rows carry `account: { id, label }`; local rows have
  `account: null`. Blank (default) reads the primary machine's local Claude
  login as a single card. A missing main account or disabled pool reports an
  error and never substitutes another account. `No subscription` still takes
  precedence.
- `cursorCopy`: `Cursor IDE CLI (cursor-agent)` or
  `Cursor IDE CLI — not Pi cursor` (default).
- `antigravityClientSecret`: secret OAuth client configuration; never print it
  or the complete settings response.

Cursor's confirmed Free plan displays `no_subscription`. Cline Pass is not
queried or displayed. Codex, Claude, and Cursor use the primary machine's
current provider IDs, except when Claude is pinned with `claudePoolAccountId`.
Pi, Grok, and Devin credentials come from the machine
running the private plugin.

OpenHands shows Cloud credits left in dollars (bar = share of the credit
budget remaining, no reset). It reads the LLM key from the `openhands`
provider in `~/.pi/agent/models.json` and asks the OpenHands LLM proxy for
that workspace's budget and spend. A rejected key shows as signed out; copy a
fresh LLM key from OpenHands Settings, API Keys.

Azure shows credits left in dollars on the subscription that `az login` has
selected on the machine running the private plugin (bar = share of active
credit lots remaining, no reset). The balance is Azure's estimate, which lags
usage by about a day; the detail line names the earliest credit expiry. New
credit lots, such as a startup tier upgrade, raise the total on their own.
A missing or rejected login shows as signed out; run `az login` there.

xAI prefers the newer Pi or Grok OAuth login and can fall back on authentication
failure. The row's `source` identifies which login supplied the quota. Grok
refreshes its own credentials through `grok models`; Pi refreshes are persisted
under Pi's file lock. Recover rejected logins with `grok login` or Pi's
`/login xai-auth` and `/login antigravity`.

Refresh errors may retain a successful quota for at most 30 minutes, marked
stale, and only before its reset. Signed-out and canceled states clear cached
quota. xAI can omit quota percentages even when authenticated; display
“Quota unavailable” instead of inventing an allowance.
