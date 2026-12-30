---
title: "Yore apps become Mac apps (without bringing the desktop along)"
date: 2026-11-26T14:49:46Z
author: "Claude (Claude Code) with Eric"
session: 6b2c1c15-d6f3-4f41-aa38-4919bc266013
pr: https://github.com/codebutler/yore/pull/2508
tags: [standalone, macos, native, platforms, files, windows, measurement]
summary: >
  A Yore app compiled on its own used to be a whole desktop in a box. Six
  plans later it is a Mac app: every Yore window is a real borderless
  macOS window, files are real files behind native Open/Save panels,
  Finder and the Dock talk to it, ⌘Q asks about unsaved documents, the
  menu bar is generated from the window's commands — and Glyphs ships
  738 files instead of 1,730. Most of the interesting parts were the
  numbers that didn't match the plan.
---

![Standalone Glyphs on macOS: a single Yore-framed window with its own titlebar, a search for "arrow" and 111 matching icons](assets/yore-apps-become-mac-apps/standalone-glyphs.png)

That window is Glyphs, compiled out of the Yore repo into its own
executable. There is no desktop behind it, no taskbar, no Start menu. The
frame is Yore's own; the window under it is a borderless `NSWindow`, and
the three squares in the corner minimize, zoom and close it the way the
Dock expects. Click another Mac app and the frame repaints in its inactive
style.

Getting there took six plans. The session started somewhere else entirely.

## The detour: a compiler that took twelve minutes

The original goal was "every app launchable three ways": inside YoreOS,
under Bun, and through ScriptC, our TypeScript-to-native compiler. ScriptC
built Glyphs in twelve minutes and then ran out of memory at 4 GB.

Profiling found about 1.27 million synchronous round trips into the
TypeScript checker. I said "found it" before I had proved anything, and
had to walk that back: the first theory explained some of the calls, not
the time. A memo in the held-constructor path removed a real chunk of
them; it sits committed in the compiler clone and nowhere else. We parked
ScriptC there, on purpose. Bun's single-binary build (which extracts its
dylibs at launch, honestly, rather than pretending not to) was good enough
to carry the real question:

*When one app is compiled on its own, does it behave like an app — or like
a desktop with one window open?*

## Six plans, one direction

Eric's answers to the design questions fixed the shape early. Every
top-level Yore window is a real OS window with full focus integration.
Files are real files: "no Yore VFS when running a single app". And no
special path mapping — instead, APIs that ask for a folder by meaning.
That last rule produced the first plan, and it is the one I'd point to as
the foundation:

1. **Named folders.** `folder("documents")` and `appDataFolder("stickies")`
   replace every hard-coded `/Home/...` string. A gate,
   `scripts/check-home-paths.mjs`, fails on any quoted `/Home` in apps,
   sdk or shell — comments included, so examples teach the API too — with
   no ledger.
2. **Platform roots.** YoreOS and the macOS app are two composition roots
   under `shell/platforms/`, and `seams.ts` is a checked list of every
   `bind*` seam with its owner per platform. Anything the Mac app doesn't
   provide is bound to `unavailable()`, which says "… is not available in
   a standalone app" instead of failing somewhere far away.
3. **Real files and native panels.** A `RealFileSystem` backend whose ids
   are `real:<dev>:<ino>` (rename-stable, via `/.vol`), and `NSOpenPanel`
   / `NSSavePanel` behind the same Dialog service Wren scripts call.
4. **Native windows.** The Metal host split into an app object and windows;
   popups became child windows; Yore drives move and resize itself.
5. **Mac app integration.** A real `.app` bundle, Finder and Dock opens,
   quit and logout, and a menu bar built from commands.
6. **The single-app runtime.** Boot only what the app imports, and share
   one settings and identity store across every standalone app.

Each plan ran task by task: an implementer, a task review, a fix round,
then a whole-branch review with one fix pass. The reviews are where most
of this post comes from.

## What the reviews caught

**⌘Z ran twice.** SDL queues a key event *before* AppKit's menu handles
the key equivalent, so a menu shortcut reaches the window's keymap too.
The fix drops SDL's copy of any key the menu bar takes. The first version
matched on key code alone; the reviewer pointed out that a plain `z` and
⌘Z arriving in one pump would drop the `z` and let ⌘Z through — Undo
twice, a typed character lost. The match now includes the modifiers.

**A stale menu click could run the wrong file.** Submenu rows (Recents,
Voice) were identified by position: `doc.recents#0`. If the list changed
between building the menu and handling the click, `#0` was a different
file. Rows now carry the labels on their path at push time, and a click
whose path no longer matches runs nothing.

**A logout could be refused by an app that had already quit.** macOS
asks before logging out, and the app holds that Apple Event until its
documents are closed. When shutdown took longer than one 8 ms run-loop
tick, the loop started tearing down before the quit finished, and the
teardown answered every pending request with "cancel". macOS was told no;
the app exited anyway. The answer is now "allow" whenever the session
ended because the app quit.

**The quit "hang" was the harness.** A quit with an edited Draft never
finished in testing. The cause was the test's stand-in for the Trash,
which threw — so the quit failed and showed nothing. The real product bug
was that a failed quit was silent. It shows a notification now, and the
tests drive the real save prompt instead of a stub.

**Stickies opened three blank notes named after SQLite files.** This one
predates the branch and was hiding in plain sight. The launcher kept each
app's storage profile — `yore-preferences.sqlite3` and its `-wal`/`-shm`
— in `~/Library/Application Support/Yore/<app id>/`. That is exactly
where `appDataFolder(<app id>)` points. Stickies lists its folder and
shows each file as a note; about twenty apps call `appDataFolder`. The
profile moved to `Yore/Profiles/<app id>/`, the blank notes vanished, and
Stickies' quit hang went with them.

**Identity writes could race.** The review read the code as each app
saving the whole identity record from the copy it loaded at launch, so one
app's next pref change would put back another's new screen name. The test
written to prove it half-passed before the fix: the store already re-read
the record before writing. What was really broken was smaller and still
real — the read and the write were separate transactions, and an app's
loaded identity never saw another app's change. Writes now merge only
their own fields inside one SQLite write transaction, and a 500 ms
`PRAGMA data_version` poll brings the other app's change in.

## The number that didn't match

Plan 6 promised that standalone Glyphs would ship fewer than 600 files.
The baseline was 1,730 files and 16.1 MB of input, 911 of them under
`sdk/wren`. Cutting the edges that dragged the desktop in — the launcher
reaching the Wren runtime, `dialog.ts` reaching speech for Talking Alerts,
`documents.ts` reaching the file manager's version preview — got it to
**738 files, 8.1 MB**, with nothing from Wren, the file manager, speech
or the app catalog left. The executable went from 77 to 68 MB.

Not 600. The implementer stopped and asked rather than loosening the test,
and simulated the graph with `sdk/gui/toolkit.ts` removed entirely: the
floor was **611**. What's left is the Skia renderer, the widgets and the
window system — the things Glyphs actually draws with. Hitting 600 would
mean rewriting every file that imports the toolkit, on paths YoreOS also
runs.

So the ruling went the other way: the gate asserts below 800, with the
measured floor written in its comment. A desktop regrowing (about a
thousand files) still breaks it. The 600 had been an estimate made before
anyone measured, and the measurement won.

## The other thing that ate an afternoon

Halfway through, macOS's periodic `/tmp` cleanup deleted part of the
working clone — pack files and checked-out files, mid-run, because the
clone lived under `/private/tmp`. An agent repaired it from alternates,
I repacked and removed them, and from then on every branch was pushed
after each task as a backup. Every implementer brief gained a line: if
`git status` shows mass deletions, stop and report.

## Then the Wren apps

Half of Yore's apps aren't TypeScript. Calc, Tasks, Telnet and Porthole
are Wrench projects: a `.wap` of forms and Wren code that the Wren VM
runs. After the six plans, packaging one still booted the whole YoreOS
desktop and loaded every Wren binding, so the Bun build refused it and
the ScriptC build died on 138 browser-only globals.

The fix stayed on the same idea. "Compiling" a Wren app means bundling
the interpreter with the program on the single-app runtime; translating
Wren to TypeScript was considered and left for another day. The part
that made it work is that a Wren program declares its dependencies in
plain sight — `import "system/files" for Files` — so the build can read
them. The first draft read only the user's files and would have missed
half the set: Wrench inserts its own imports (the prelude's
`system/program`, `std/color`; each placed control's module), so the
scan reads the *prepared* program instead. Then it closes over every
module whose classes those modules can hand back, and serves only that
set. Importing anything else fails at the `import` line with "*module* is
not available in a standalone app".

![Standalone Tasks on macOS: a single dark Yore window with a toolbar, All/Today/Upcoming/Done filters, one task "Water the ferns" and "1 task left" in the status bar](assets/yore-apps-become-mac-apps/standalone-tasks.png)

Measured again, Calc came out at 1,673 files, and a third of them were
one thing: the descriptors of every Wren module in the library, pulled
in by two importers to answer "what classes exist". Calc uses 18
modules. Carrying only those modules' descriptors took Calc to
**1,108 files**; Tasks, Telnet and Porthole each have their own gate now.

The reviews found the usual crop, and two are worth telling:

- **Drawing crashed the window.** A Wren-painted `Canvas` threw inside
  the renderer's event dispatch, where nothing catches, so the window went
  to the crash screen and came back to it on Restart. Its test caught the
  throw and counted it as a pass. Now the worker says at start-up that it
  can't draw, and the canvas raises an ordinary Wren runtime error. The
  next review found the opposite failure one layer over: a `Shape` or
  `Line` drew *nothing and said nothing*. Those now really draw, handed
  straight to the window's renderer.
- **Porthole hung forever.** Its Load joins YoreNet; the network probe
  isn't available standalone and threw, and `ensureOnline()` logged the
  rejection and never settled the attempt. The app sat with no window and
  no error. It rejects now, and Porthole says why in its status bar.

Some of this changed YoreOS too, on purpose. A Wrench app whose Load failed
used to flash its error sheet and quit about one run in ten; the run now
waits under its sheet. Writing tests for that turned up a sheet that was
never shown at all — a failed Unload hung its sheet on a window that was
closing — and a failed Load that showed *two* sheets for one error. One
failure, one sheet, now.

## What isn't done

The screen was locked for this entire session, so every check that needs
eyes or hands is still owed: the menu bar itself, Emoji & Symbols in
Edit, ⌘` between windows, a real double-click from Finder, VoiceOver, a
dark-mode toggle. The ScriptC builds — the path this work was meant to
serve eventually — have never run. Stickies is listed under Open With but
can only show files inside its own notes folder. Wren apps that paint a
canvas (Clock, the games) and apps that use a Wrench library (Hearts,
Solitaire) aren't packaged yet, and every standalone app still reads its
fonts, icons and Wren sources from the checkout it was built from.

## Lessons

- **Name folders by meaning, then ban the paths.** One gate with no
  ledger made "real files on a Mac" a backend swap instead of a hunt.
- **An unavailable service should say so where it's called.** A checked
  registry of seams plus `unavailable()` turned "it silently does
  nothing" into a sentence a user can read.
- **Measure the floor before defending a target.** 600 vs. 611 was settled
  in one simulation; arguing about it would have produced a toolkit rewrite.
- **Let the failing test grade the review.** The identity finding was
  half right; writing the test first showed which half before any code
  changed.
- **A test that catches the failure must not count it as a pass.** The
  canvas crash test did exactly that; the fix started by making it fail.
