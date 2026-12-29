# Set up bbb: instructions for the AI doing it

You are setting up bbb for the person you are talking to. bbb is a
version of [bb](https://github.com/get-bb/bb), an app for running AI agents
side by side: each conversation is a thread, threads belong to projects, and the
person's own agents (Claude Code, Codex and others) do the work.

Done means: bb is running, their real projects are in it, it behaves the way
they like to work, and a first thread is under way on something they care about.

You already know things about this person that bb does not. Use them. Suggest an
answer to every question instead of asking blank ones, and skip any question
they have already answered.

## Rules

- Talk in plain language. Do not make them run commands you can run.
- Ask before signing in to anything, installing Node or Git, or turning on
  access from other devices.
- Never print, copy or upload keys, tokens or the contents of private files.
- An existing official bb install stays as it is. bbb keeps its own data
  in its own folder. Never point it at `~/.bb` or copy a database from there:
  the two store data differently and it can be damaged.

## 1. Look before you ask

You need Node.js 22.19 or newer, 24, or 26, and Git. Then download the kit to
any temporary folder and let it look around. This changes nothing:

```bash
curl -fsSLO https://github.com/Hankyone/bbb/releases/latest/download/kit.mjs
node kit.mjs check
```

It reports the coding agents it found, whether official bb is there, and the port it
will use. On Windows, Git means [Git for Windows](https://git-scm.com/download/win).

Also gather, from what you already know and from folders this person uses:

- which projects they worked on recently, and what each one is
- every coding agent they use, and which one they use most. `check` finds the
  ones that run in a terminal. Someone who only uses a desktop app, such as
  Claude, ChatGPT or Cursor, may still need that agent's terminal version.
- how they like to be talked to, and any standing instructions they gave you

## 2. Ask, in one short round

Ask these together, each with your suggested answer. Use your question tool if
you have one.

1. **What do you want to use it for?** Building software, running a business,
   research, writing, or a mix. This decides which projects to add and what the
   first thread should be.
2. **Which projects should be in it?** List the ones you found by name and let
   them add or drop some. Folders that are not code are fine.
3. **How much may agents do without asking?** Explain the choice honestly:
   - `full`: agents run commands and change files anywhere without asking.
     Fastest, and what bbb is tuned for, but a mistake is not stopped.
   - `auto`: agents work freely in the project and ask before riskier steps.
     Suggest this one unless they already run agents without prompts.
   - `accept-edits`: agents edit project files and ask for most other things.
4. **Which agents do you use, and which should new threads start with?** Name
   the ones you found, ask whether any are missing, and suggest the one they use
   most. Each uses their own account or subscription. One is enough.
5. **Thread recaps?** After a thread goes quiet, bb writes a one-line summary of
   where it stands. It uses a small model on their own subscription, a little
   for each thread. Suggest yes, unless they are often near their limit.
6. **A browser for agents?** Agents can open websites, check pages and take
   screenshots in a separate browser that is not signed in to anything. Suggest
   yes.
7. **Small preferences:** sounds when an agent finishes (on by default), start
   when they log in, and a daily check for new versions. Suggest yes to all.

Leave everything else at its default. They can ask bb to change it later.

## 3. Install

```bash
node kit.mjs install
```

The first install can take five minutes or more, so run it in the background or
with a long time limit. It downloads the release, starts bb, adds the plugins and applies the
defaults: the inbox-style sidebar, one usage meter, and no usage reports. It
prints the address and the path of the installed kit. Use that installed kit
from here on; below it is `KIT`.

If `pluginProblems` is not empty, look into each one before you continue. If the
install fails, read the message, fix the cause and run it again; it picks up
where it stopped.

## 4. Make it theirs

`node KIT bb …` is bb's own command line. `node KIT bb guide` explains
everything it can do; read a chapter before using a command you are unsure of.

**Permissions.** Set the most that agents may do, using their answer to question 3.
They can change it later in Settings → Machines.

```bash
node KIT permissions auto
```

**Agents.** Do this for every agent they named in question 4, not only the
default. This shows what bb can use:

```bash
node KIT agents
```

- **Listed under `canBeAdded`:** it is on this computer but bb does not know it
  yet. Add it with `node KIT agents add <id>`.
- **`not_installed`:** offer to install it. For Claude Code, Codex, Pi and Grok
  Build use `node KIT bb machine provider-cli install <machine-id> <id>`, with
  the machine from `node KIT bb machine list`. For others, follow the maker's
  own instructions.
- **`unauthenticated` or `expired`:** walk them through the `signIn` command
  shown. Most open a browser page that the person has to approve.
- **Not listed at all:** look for it in `node KIT bb acp registry` and add it
  with `node KIT bb acp add <id>`. For anything else, read the `acp-provider`
  skill (`node KIT bb skill --help`).

Google has replaced Gemini CLI with Antigravity for personal accounts. If they
used Gemini CLI, set up Antigravity (`acp-antigravity`, command `agy`) instead.

If you just installed an agent and bb still says `not_installed`, run
`node KIT stop` and `node KIT start` from a shell that can find it.

Then test them all. Each one gets a short message and must answer, which is the
only sure sign that it is signed in. The test threads are deleted afterwards.

```bash
node KIT agents test claude-code codex
```

`said` gives the agent's own reason when one fails. Usually it is signed out: run
that agent's own sign-in command, then test it again. Two others are common:

- **Pi only runs with `full` permissions**, so it cannot be used with a lower
  limit. Let the person choose, and do not raise the limit just for this.
- **The account does not include the agent**, or its maker has replaced it. Say
  so and leave it out.

Tell the person which are left and why. Last, set the default to one that passed
and hide agents they do not use:

```bash
node KIT bb settings general defaultProviderId claude-code
node KIT bb provider disable acp-grok
```

The usage meter shows only services they are signed in to.

**Titles and voice.** Thread names, commit messages and voice input need Codex
signed in, or a bb account from getbb.app, which has a daily limit. With only
Claude Code, threads are named after their first message and voice input is off.
Tell them, and offer the one that suits them. `node KIT bb settings ai-services
show` lists what is ready.

**Recaps.** Only if they said no:

```bash
node KIT bb plugin disable bb-recap
```

**Browser.** On a Mac or Linux, bb's own Browser Automation plugin is already on.
It uses Chrome or Chromium, so tell them if neither is installed. If they said no:

```bash
node KIT bb plugin disable browser-automation
```

That plugin does not run on Windows. There, if they said yes, install Microsoft's
Playwright command line and its skill, which every agent in bb can use:

```bash
npm install -g @playwright/cli@latest
playwright-cli install --skills=agents --global
playwright-cli install --skills=claude --global
```

It uses Chrome. On a PC without Chrome, agents can add `--browser=msedge`.

Check it once: start a thread that opens https://example.com in a browser and says
where its link goes, then delete the thread. The first use on a Mac or Linux
downloads about 60 MB.

**Projects.** Add each one they chose, with a name they would recognise. bb uses
the folder where it is and does not move or copy it.

```bash
node KIT bb project discover
node KIT bb project create --name "<name>" --root "<folder>"
```

`discover` only finds Git folders used recently inside their home folder, so also
look in these places before you say the list is complete:

- **Where their agents have worked:** the `projects` keys in `~/.claude.json` and
  the `[projects."…"]` headings in `~/.codex/config.toml`. Read only the folder
  names, because these files can hold private settings.
- **Other drives and folders that are not Git:** ask where they keep their work.
- **Projects that are only on GitHub:** `gh repo list`, if they use the GitHub
  command line. Ask before you clone one, and where to put it.

Leave out temporary folders, copies and worktrees. Add the handful they work on
now, not everything you find. Mark their main ones with
`node KIT bb project update <project-id> --priority 1`, which keeps them on top.

**Past conversations** are not brought in. They stay in the app they came from.
If they want to continue one, put a short summary of it in the first prompt of a
new thread.

**Standing instructions.** Agents in bb read the same files as before, such as
`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `AGENTS.md` in a project. If
this person told you things that are not written down anywhere, offer to save
them. Show them the text first.

**Preferences.**

```bash
node KIT bb plugin disable chime       # only if they do not want sounds
node KIT autostart on                  # only if they said yes to starting at login
node KIT watch                         # only if they said yes to the daily check
node KIT bb theme list                 # if they want a different look
```

**Phone or other computers.** Only if they ask. This uses bb's own getbb.app
service and needs an account there. See `node KIT bb guide machines`.

## 5. Hand over

Open the address in their browser. Then start the first thread, on the project
and task that came out of question 1. Put what you know into the prompt, because
the new agent has not seen this conversation: what the project is, where it
stands, what they want next, and how they like to work.

```bash
node KIT bb project list
node KIT bb thread spawn --project <project-id> --title "<title>" --prompt-file <file>
node KIT bb thread wait <thread-id> --status idle --timeout 300
node KIT bb thread output <thread-id>
```

It uses the default agent and the permission limit you set. Check that it got
going and did not stop to ask for a sign-in.

Finish by telling them, in a few lines:

- the address, and that it starts by itself if they chose that
- which projects are in and what the first thread is doing
- which agents are ready to use, and any that still need something from them
- how to begin a new thread, and that they can ask any thread to change bb itself
- how updates work: they say "update bbb" to any agent

Run `node KIT status` and fix anything it reports before you say it is done.
