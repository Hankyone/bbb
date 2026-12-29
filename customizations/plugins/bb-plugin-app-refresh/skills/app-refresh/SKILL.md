---
name: app-refresh
description: Reload the running bb window after plugin UI or host-chrome changes. Use after `bb plugin reload`, sidebar/CSS edits, or any change that does not show up until the app is refreshed. Trigger on "refresh the app", "reload the window", or when a UI change is not visible yet.
---

# App refresh

`bb plugin reload` remounts a plugin. Some surfaces still keep the old
DOM or React tree until the window reloads.

After a UI-visible plugin change, run:

```
bb refresh
```

That sets a one-shot flag. A content script in every open bb window
sees it and calls `location.reload()`. The same token will not reload
the same tab twice.

Do not restart `bb.app` for this. Do not run `bb refresh` in a loop.
One call after the reload/build is enough.
