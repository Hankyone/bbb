# Changelog

All notable changes to Recap are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- Each recap stores what its thread needs (needs you, to review, waiting, done) and a short phrase, from the same model reply. `bb recap show` and `list` print it, `--json` and the `recap_statuses` RPC return it, and T3 Sidebar shows it on thread cards.

### Changed

- The thread's latest recap shows inside its empty message box, replacing the usual hint text. The box grows to fit it and keeps that height while you type.
- Hidden recap workers are deleted once their summary is stored, instead of archived, and a background cleanup deletes the ones older versions left behind.

### Removed

- Triage: its page, sidebar badge, OpenRouter lane scoring and Needs me scores, the `bb recap triage`, `later` and `wake` commands, and the `decisionApiKey`, `laneModel` and `timeModel` settings. Stored triage data stays in the plugin database. Summaries are unchanged.

## 0.4.0 - 2026-12-08

### Added

- Triage: a navigation rail panel, also opened by holding the Recap button, that sorts every open thread into Needs you, Waiting, Later and Done with decision models on OpenRouter (Gemini Decision 1 for lanes, Liquid d1.3-ultra for return times by default). The rail badge counts threads that need you.
- Later parks a thread until a guessed or chosen time, or until a running thread finishes; idle threads are archived and brought back with a fresh recap and a push notification.
- Uncommitted or unpushed git work a thread made puts it in Needs you with a Commit & push action; untraceable work in a shared checkout is listed per project.
- One at a time view with swipe to archive or keep, drag to correct a lane, Archive all for Done, and Undo.
- `bb recap triage`, `bb recap triage sort`, `bb recap later` and `bb recap wake`, plus `decisionApiKey`, `laneModel` and `timeModel` settings.

## 0.3.0 - 2026-11-01

### Changed

- Show the recap in a small popup from a Recap button in the thread header instead of a banner above the composer. A green dot on the button marks a fresh recap; opening the popup with none generates one.
- Remove the display mode setting, the Recap panel, and the composer banner.
- Run recap workers in an empty personal workspace on the thread's machine instead of the project checkout, so project settings such as MCP approval prompts cannot stall a worker on any provider.
- Start workers in the most restricted permission mode the chosen provider supports.

### Fixed

- Read the whole bounded transcript again: newer BB builds no longer send `hasOlderRows`, so recaps stopped after the latest timeline page.

## 0.2.4 - 2026-10-09

### Added

- Add an Expanded banner display mode: the compact banner opens expanded and can still be collapsed.

### Fixed

- Move Refresh and Expand/Collapse into the compact banner's header line, so the recap text spans the full banner width below it. On phones that header's Refresh is a ↻ icon that spins while busy, and Expand/Collapse shows only its arrow. The Recap card keeps a text Refresh label.
- Keep the Refresh label at a fixed width, so the "Automatic · time" line beside it does not reflow while the button briefly reads "Loading…" or "Generating…".
- Treat a thread as still active while a child thread is starting, active, or stopping, so recaps wait until that work finishes.
- Hide the previous thread's recap while the next one loads, and reset whether the banner starts open from the display mode.
- Keep a stored summary on screen when a refresh or generation returns no new recap, and still show the error.

## 0.2.3 - 2026-10-01

### Fixed

- Keep incremental recaps correct when older timeline pages fall outside the bounded history window, and retain context from existing recaps after upgrading.
- Prevent queued automatic recaps from starting after automatic generation is disabled.
- Keep generation errors visible after refreshing the Recap panel.
- Preserve the last usable recap when cleanup removes a suppressed refresh attempt.

### Changed

- Share model-option normalization and typed generation reasons across their consumers.

## 0.2.2 - 2026-09-25

### Changed

- Prevent recap generation for hidden threads, including hidden workers.
- Abort generation when a thread becomes hidden and recheck visibility before
  submitting its transcript.

## 0.2.1 - 2026-09-14

### Changed

- Refresh recaps with the previous summary and only the new turns, reducing repeated transcript input.

## 0.2.0 - 2026-08-31

### Added

- Limit concurrent recap workers and retry transient automatic failures.
- Capture fictional-data screenshots of recap displays and settings.

### Changed

- Schedule automatic recaps from thread activity instead of scanning idle threads at startup.
- Hide the composer recap banner while editing an inline message.

## 0.1.0 - 2026-08-30

### Added

- Release Recap as a BB plugin for generating and displaying thread summaries.
