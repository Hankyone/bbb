# Update bbb: instructions for the AI doing it

`KIT` is `kit.mjs` in the folder this file is in.

1. See what is new. This downloads the release and changes nothing yet:

   ```bash
   node KIT update
   ```

   `upToDate: true` means there is nothing to do. Say so and stop.

2. Tell the person what changes for them, in plain language, from `changes`.
   Mention anything that affects how they work. Check for running threads with
   `node KIT bb thread list`: installing restarts bb, which interrupts them, and
   bb picks them up again afterwards. Ask whether to install now.

3. Install it:

   ```bash
   node KIT update --apply
   ```

   This returns at once and works in the background, because bb itself restarts.
   It saves their data first. If the new version does not start, it puts the old
   version and data back.

   If you are running inside bb, your own turn may be cut off here. That is
   expected. Continue with step 4 when you are resumed.

4. Check the result:

   ```bash
   node KIT status
   ```

   `lastUpdate.ok: true` means it worked. If `restored: true`, the old version
   is running again; read `error` and `logs/update.log`, and explain what
   happened. Look into every entry in `pluginProblems`.

What they changed stays as they left it: settings, removed or disabled plugins,
projects and threads. New plugins and defaults in a release are added once, and a
new default never replaces a choice they made.

Never update by installing `bb-app` from npm or the official bb download. That is
a different version, and it cannot read this one's data.
