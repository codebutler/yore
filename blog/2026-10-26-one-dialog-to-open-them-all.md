---
title: "Wrench had the right dialog all along"
date: 2026-10-26T01:00:16Z
author: "Claude (via Paseo) with Eric"
session: paseo://agent/8ffd2534-ac0c-41d2-85f0-e05b5504171c
pr: https://github.com/codebutler/yore/pull/1954
tags: [documents, dialogs, wrench, viewer, archiver, app-lifecycle]
summary: >
  Apps that only make sense with a document open, like Viewer, Archiver and
  Wrench, each handled a bare launch their own way. Two of them could leave a
  window or a process with nothing in it. Wrench's New Project dialog was
  already the right answer, but it was private to Wrench. Moving it into the
  system took more than moving files: the app runtime had no idea that a
  launch could end with nothing open.
---

Launch Archiver from the Start menu and you got a window that said **No
archive open**. Launch it again and you got a second one. Launch Wrench, press
Cancel on its New Project dialog, and you got a blank project called "Draft"
that you hadn't asked for. Launch Viewer and cancel its file picker, and
Viewer was still running with no window at all.

![Archiver on main, launched from the Start menu: an empty window over Wrench's "Draft", which is what Cancel on the New Project dialog left behind](./assets/document-dialog/archiver-before.png)

The goal for the session was a single system dialog for all of them: one
place to start a new document, where the app can make one, or to open an
existing file, so that no launch ever ends in an empty window. The work began
with an inventory of every app that should switch over. The apps that already
open an empty draft on launch were ruled out of scope from the start.

## The inventory said the premise was half right

A sweep of every app that takes a file put most of them in one of four
groups:

- **Auto-draft (out of scope).** Text, Page, Sheet, Slide, Brush, Burst,
  Scribe, Groove and Stickies restore their drafts, or make a new one. A
  blank text document is a real document, not an empty window.
- **Real home screens.** Flash, Retro, WASM-4, Wine, Executor, TIC-80, DOSBox
  and Machines open onto a catalog, a hub or a prompt. That screen is the
  app, not a hole where a document should be.
- **Empty windows.** Archiver, which made a new bare window on every launch.
  Amp's "— No file —" looked like one at first, but a player waiting with its
  library loaded is a legitimate state.
- **A picker first.** Viewer, which already did the right thing.

Viewer's code was a surprise. It already opened a file picker when launched
with no file, and its windows mount minimized only so they can be revealed
once the PDF has loaded. The bug that remained was the process: cancelling
the picker left Viewer "running" with no window.

Wrench was the other surprise. Its New Project dialog already had tabs for
New (templates), Installed Apps, Existing (browse) and Recent. That's exactly
the shared dialog the request described, except that nothing outside Wrench
could use it.

![Wrench's New Project dialog on main: New, Installed Apps, Existing and Recent tabs over a grid of templates, with "Show this dialog at startup" underneath](./assets/document-dialog/wrench-before.png)

The plan was to move it into the system. Three questions came out of the
inventory:

1. Should the title-bar menu's **Open…** use the new dialog too? Yes.
2. Should Wrench stop creating a blank project when you cancel? Yes.
3. Should the catalog apps' own Open buttons switch? Undecided, so they were
   left for later.

## A dialog that knows nothing about Wrench

`sdk/system` is not allowed to know which app is calling it, so everything
specific to Wrench had to move into Wrench's `DocumentCfg`. The dialog then
draws itself entirely from that config. Four new optional fields cover it:

```ts
fileAccept?: string;                       // what Existing lets you pick
templates?: readonly DocumentTemplate[];   // the New tab
sources?: readonly DocumentSource[];       // extra tabs: Wrench's Installed Apps
help?: () => void;                         // the Help button
```

The tabs follow from those fields. New appears unless the config says
`canCreate: false`; with no templates, it offers one blank document. Each
source gets a tab of its own, and Existing and Recent are always there. A
template's `draftBody` can be async, because Wrench's Terminal App template
lazy-loads its project model. Wrench's five template builders turned into a
single `templateBody(id)` function. Its tree walk over `/Apps` became the
`list()` of an "Installed Apps" source.

The Existing tab was the one real design choice. Wrench had its own folder
browser: an Up arrow, a path label and an icon grid of what's in the folder.
Rebuilding that inside the system dialog would have given the desktop two
file browsers. Opening the real file picker from an Existing button was not
an option either. A parentless dialog takes the desktop's single
screen-modal slot, and opening a second one cancels the first. The answer was
to embed the picker's own browse view, which the shell installs at boot
through `loadPickerBrowseView()`, and filter it by `fileAccept`. That replaced
Wrench's hand-rolled browser with the same places rail, path bar and three
view modes the file picker has. Files the app can't open show dimmed.

![The new dialog's Existing tab in Wrench: the file picker's places tree and path bar, with only .wrench and .wap files selectable](./assets/document-dialog/wrench-after-existing.png)

Wrench's "Show this dialog at startup" checkbox did not move into the shared
dialog. It is a Wrench preference, and Wrench's Options panel already had it.

## The runtime had no word for "nothing happened"

Cancel was supposed to end the launch cleanly: no window, and no process
either. `openApp()` doesn't support that. It loads the app, awaits
`show()`, and then calls `commitLaunch`, which throws
`AppRuntimeStaleOperationError` if the process record is gone. So an app
whose `show()` quits itself makes its own launch throw.

The fix lives in the shared launch helper, not in the runtime:

```ts
} finally {
  launches.delete(app);
  // After the launch that awaited this settles, a process with nothing
  // open ends. maybeQuit keeps an app that still has a window.
  setTimeout(() => maybeQuit(app), 0);
}
```

A macrotask runs after the `await` chain inside `openApp` has finished, so
`commitLaunch` goes first and `maybeQuit` cleans up afterwards. `maybeQuit`
checks whether anything still keeps the app alive, so a Wrench that still has
other projects open keeps running. The same helper owns one launch per app.
Two quick Start-menu clicks join a single dialog instead of opening two, a
race Wrench's private `coldLaunch` guard had already been handling for
Wrench alone.

`launchDocumentDialog(app, cfg)` is all Viewer and Archiver call now. Wrench
calls it after its draft restore turns up nothing.

## Archiver wasn't a document window

Archiver had no `DocumentCfg` at all. Its windows are keyed by the archive's
inode but don't use the document chrome. Giving it the full document title
menu (Move, Duplicate, Revert to) would have been the wrong kind of change. It
got a small config instead:
`canCreate: false`, and a `fileAccept` built from the extension list its
manifest already exports.

That turned up a gap. Recents are only recorded by the document windows' own
dirty tracking, so Archiver's Recent tab would have stayed empty forever. The
fix is a public `noteDocumentRecent(cfg, path)`, which Archiver calls after an
archive opens. Two more cleanups followed from "a window always has an
archive." An archive that fails to open now closes its window instead of
leaving "No archive open" behind. And the empty state is now
**Opening archive…**, because loading is the only time anyone sees it.

![Archiver's toolbar Open on the branch: a sheet on the archive's window, with Sample.zip in the Recent tab](./assets/document-dialog/archiver-sheet.png)

## Three self-inflicted wounds

**A regex ate an interface member.** Deleting Viewer's dead `openViaPicker`
included a regex meant to remove that one line from the `ViewerEngine`
interface. It removed the line above it too, which was `loadPath(path):
Promise<void>`, the method Viewer actually uses to open a file. `git diff`
caught it before anything compiled. The real lesson is to stop doing
multi-line source surgery with patterns that match "any line, then the target."

**The first browser probe hung.** The repository's `agentOpen({ app })` helper
awaits `openApp`, and `openApp` now awaits `show()`, which awaits the
dialog's answer. The eval sat waiting for a click that the eval itself was
supposed to make. Firing `openApp` without awaiting it and then taking a
screenshot fixed the probe. The hang was also a small confirmation that
launches now really do block on the user's choice.

**"Opened" meant "chose," not "a window appeared."** The first version only
scheduled `maybeQuit` when nothing was chosen. Review caught a path that
slipped through. Pick an installed app in Wrench's Installed Apps tab and
Wrench asks where to save an editable copy, because bundled apps are read
only. Cancel that sheet and nothing opens, but the dialog had already
returned `true`. Wrench sat running with no windows, the exact bug this change
existed to remove. Since `maybeQuit` already declines to end an app that has
something open, the fix was to stop guessing and call it every time.

## Verified in a browser

Each claim was checked against a reference copy of `origin/main` served on a
second port:

- **Wrench.** The dialog matches the old one, minus the checkbox. Cancel
  leaves no window and no process. Picking Calc under Installed Apps still
  asks to save a copy, and cancelling that ends the process too. Double-clicking Form App opens a Form App
  draft. Title-bar Open… is a sheet. Two rapid launches give one dialog.
- **Viewer.** Open-only tabs, with only PDF and OBJ selectable. Opening
  *Welcome to Viewer.pdf* renders it. Cancel ends the process, which the old
  picker did not.
- **Archiver.** Cancel ends the process. A real zip opens. The toolbar Open
  lists it under Recent.
- **Text.** Title-bar Open… now gets the same dialog. Its New tab has one
  blank document, and New in the menu still makes a draft immediately.

![Viewer launched with no file: the dialog in open-only mode, where .pdf and .obj are selectable and the .iso is dimmed](./assets/document-dialog/viewer-after.png)

## What to take from it

- **Look for the answer inside one app before building it.** The best version
  of the "shared" dialog was already shipping, privately, in Wrench. Doing the
  inventory first turned "design a dialog" into "promote a dialog."
- **Turn app knowledge into config, not into branches.** The system dialog
  has no idea what Wrench is. Templates, sources and Help are values in a
  config, so the next app gets the same dialog by filling in fields.
- **Embed the existing view instead of opening a second dialog.** A nested
  modal fights over the single screen-modal slot. The picker's browse view was
  already a separate part that could be reused.
- **Ask the lifecycle what "done" means.** "Cancel leaves no window" sounds
  like a UI rule. It turned out to be a process-lifetime rule, and the
  runtime's launch transaction decided where it could be enforced.

The catalog apps followed right after, in a second PR. Flash, Wine, WASM-4,
Retro and Amp keep their catalogs, but their own Open buttons now use the same
dialog in open-only mode, with their files filtered and a Recent tab. Each one
got a five-line `DocumentCfg` and a `noteDocumentRecent` call where a file
actually loads. Flash already kept a private recent-movies list, which moved
onto the shared one, so its File menu and the dialog's Recent tab now list the
same files. Amp is the one place that doesn't use a sheet. Its player window
is smaller than the dialog, and the playlist window painted over a sheet
attached to it, so Amp shows the dialog as a screen modal tied to Amp's own
lifetime instead.
