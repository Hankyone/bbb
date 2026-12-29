<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/bbb-banner-dark.jpg">
  <img src="assets/bbb-banner-light.jpg" alt="bbb" width="100%">
</picture>

# bbb

Run all your AI agents side by side in one app. bbb is a version of
[bb](https://github.com/get-bb/bb) with a calmer sidebar and more built in, and
your own AI sets it up for you.

## Install

Open Claude Code, Codex or another coding agent on your computer and say:

> Set up bbb for me: https://github.com/Hankyone/bbb

It asks a few questions, connects the agents you use, adds your projects and
starts your first thread. Agents run on your own accounts and subscriptions.

Works on Windows and macOS. Linux is untested. If you already use bb, your
existing install stays as it is.

## What it adds to bb

- **Inbox sidebar:** one list of threads that never reorders itself.
- **Projects board:** every project and its Git state, with one-click sync.
- **Always on:** a thread can wait for something to happen, then act.
- **Goals and to-dos:** long threads keep a visible goal and checklist.
- **Recaps:** a short summary of where each thread stands.
- **Usage meter:** what is left on the subscriptions you use.

## Update

Say "update bbb" to any agent in the app. It shows what is new and backs up
your data first. If the new version does not start, it goes back to the old one.

## Good to know

- During setup you choose how much agents may do without asking.
- No usage reports are sent.
- This is not an official bb release, so please report problems here.

For agents: start with [SETUP.md](SETUP.md), or [UPDATE.md](UPDATE.md) for an
existing install.

## Credits

bb is made by Michael Yong and contributors. The sidebar builds on
[bb-plugin-t3sidebar](https://github.com/SawyerHood/bb-plugin-t3sidebar) by
Sawyer Hood. Goals and to-dos build on
[bb-plugin-session-goal](https://github.com/agustif/bb-plugin-session-goal) and
[bb-plugin-todo](https://github.com/agustif/bb-plugin-todo) by agustif.
[MIT licensed](LICENSE).
