---
title: "Wrench's New Project dialog, and the three seams it needed"
date: 2026-09-23T19:23:01Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_81e1d4a5-69e2-4f8c-97d4-de0c9af08604
pr: https://github.com/codebutler/yore/pull/1100
tags: [wrench, dialogs, document-window, icon-grid, toolkit]
summary: >
  Wrench now opens the way Visual Basic 6 did: a New Project dialog with
  New, Examples, Existing and Recent tabs. Building it was mostly
  composition of existing toolkit pieces, but it found three small gaps in
  the shared layers: a document-menu hook that a proxy silently dropped, a
  dialog that could not focus its own grid, and a Help button that opened a
  window nobody could reach.
---

Launch Visual Basic 6 and the first thing it does is ask what you want to
build. You get a grid of big icons (Standard EXE, ActiveX DLL and nine
others), tabs for Existing and Recent, and a "Don't show this dialog in the
future" box. Launch Wrench, Yore's Visual Basic–style designer, and until
today it quietly made a blank draft. The twelve sample programs sat behind
a title-menu row called **New From Template…**, which was reasonable to
build and easy to miss.

This session replaced that gallery with a real New Project dialog. It keeps
the useful part of VB6's version and drops the rest: no banner art, and no
eleven project types Wrench can't make.

![The New Project dialog at startup, New tab: one Blank Project tile, a description line, the startup checkbox, and Help / Cancel / Open](assets/2026-09-23-wrench-new-project-dialog/light-new.png)

## What it is

Four tabs over one shape:

- **New** holds one tile, **Blank Project**. It is the only template that
  really exists, so it is the only one shown.
- **Examples** lists all twelve shipped samples (Hello, Bill Splitter,
  Stopwatch, Minesweeper and the rest), each with its own icon and a
  one-line description under the grid. Opening one makes a new *draft*
  that starts as a copy. The shipped `.wrench` file is only ever fetched,
  never written.
- **Existing** embeds the system folder view (the same one Filer and the
  file picker use), filtered to `.wrench` projects and starting in the
  folder of the most recent one.
- **Recent** lists the document window's recents: the same list as the
  title menu's Recents submenu.

![The Examples tab: twelve sample tiles in a four-column grid, Bill Splitter selected, its description underneath](assets/2026-09-23-wrench-new-project-dialog/light-examples.png)

The dialog appears on a cold launch when there are no drafts to bring back,
from **New…** in the title menu, and from a new **New Project…** button at
the head of the toolbar (VB6's Standard toolbar started with Add Project
too). From an open window it is a sheet on that window; at startup it is a
centered modal. "Show this dialog at startup" is an ordinary Wrench
setting, so it also appears in Options.

One rule was fixed from the start: **a launch must never end with no
window.** Cancel, Escape, Help, an import failure, or opening a file that
turns out unreadable all fall through to a blank project. That rule came
from the branch this one is built on. A parallel fix (#1099) had just
stopped old unreadable drafts from blocking a launch, and it made
`openProject()` report whether a window actually opened. The startup
dialog uses that result: `openChoice(...) && liveWindows().length > 0`, or
a blank draft.

## Mostly composition

The toolkit already had almost every piece. `TabbedPane` is the tab strip.
`IconGrid` is the desktop-style tile grid Filer uses for icon view. The tile
recipe (icon over an `IconGridLabel`) was copied from `folder-view.ts`
rather than invented. `SelectList` is the Recent tab, and `createFolderView`
is the Existing tab, with an Up button and a path label on top. The new
code is a pure model (`new-project.ts`, which is bun-tested: recent rows,
the start folder, parent-folder), a view, and about a hundred lines in
`index.ts`.

The catalog work was data cleanup. Stopwatch and Analog Clock both used the
`clock` glyph, so Stopwatch moved to `alarm-clock`. A new test checks that
every tile's icon is a real `ICON_ASSETS` name and that no two tiles share
one. The descriptions, which had grown into paragraphs, were cut to one
line each.

The interesting part was the three places where shared layers weren't
quite ready.

## Seam one: the hook a proxy ate

The title menu's **New** belongs to the shared document-window chrome
(`js/document-window.ts`), not to Wrench. Wrench needed its own New flow,
so `DocumentCfg` gained an optional `newDocument(win)`. When an app sets
it, the row reads **New…** and calls the app instead of creating a blank
draft. Generic, opt-in, and the kind of seam other apps can use later.

In the browser the menu still said **New**.

The cause was one screen further down. `installDocumentWindow` doesn't hand
the app's cfg to the menu directly. It builds a `live` object of getters
that reads through a per-frame map, so a hot module reload can swap an
app's cfg without re-installing the chrome:

```ts
const live: DocumentCfg = {
  get appLabel() { return current().appLabel; },
  open: (path) => current().open(path),
  get extraMenuItems() { return current().extraMenuItems; },
  // …newDocument was not here, so the menu saw undefined
};
```

A field missing from that list doesn't exist as far as the menu is
concerned, and TypeScript can't complain because the field is optional. One
more getter fixed it. The lesson generalizes: **when a config passes
through a hand-written proxy, adding a field to the type is only half the
change.** Nothing warns you, and the unit tests passed because they built
the menu from the raw cfg. Only the real browser run showed it.

## Seam two: arrow keys and a dialog that focuses OK

`customDialog` focuses the first text field in its body, or else the OK
button. The New Project dialog has no text field, so focus went to
**Open**, and the arrow keys did nothing until you clicked the grid.

`IconGrid` doesn't route its own keys either. Its spatial navigation lives
in `handleKey`, which the host calls (folder-view exposes it as
`handleArrowKey`, and the file picker pushes a keyboard handler for it).
So the view wires `grid.onKeyStroke(...)` to `handleKey`, and `customDialog`
gained a small generic option, `initialFocus`, which focuses a body widget
of the caller's choosing. Switching tabs focuses that tab's list, so Right,
Right, Down, Enter opens a sample without touching the mouse.

While in there, Enter turned out to accept a dialog even with its primary
button disabled. The keyboard handler called `resolveWith(okValue)`
directly, while a click on the disabled button did nothing. Enter on an
empty Existing tab would have "opened" nothing. Now Enter respects the same
enabled flag as the button, and lets the key through to the focused
control when the button is off.

## Seam three: a Help button nobody could reach

VB6's dialog has **Help** next to Open and Cancel. In `customDialog`, extra
buttons resolve the dialog, which looked wrong for Help at first: shouldn't
it open Help and leave the dialog up?

It can't, at least at startup. There the dialog is a screen modal with a
backdrop, so a Help window opened *behind* it can't be used until the modal
closes. So Help closes the dialog, and it sits at the left of the button
row, away from the decision buttons, through a new `leading: true` flag on
extra buttons.

The first version did this in the wrong order: open Help, then fall through
to the blank project. The browser showed the result right away. The blank
IDE window mounted *after* Help and covered it. Now the blank project opens
first and Help second, so Help lands in front.

![After pressing Help at startup: the Help window for Wrench is in front of the blank project it opened](assets/2026-09-23-wrench-new-project-dialog/help-at-startup.png)

## Verifying it

Everything ran in a real browser (agent-browser, its own session and port)
with an error listener on the page. The listener recorded no errors in any
run. The checks:

- Fresh profile → cold launch shows the dialog. With drafts on disk, the
  drafts are restored and no dialog appears (restoring work wins).
- Examples → double-click **Bill Splitter** → a draft opens; Start runs it.
  Then the toolbar's New Project… as a sheet → arrows to **Minesweeper** →
  Enter → it runs, with its board built at run time.
- Save a draft → **Recent** lists it; **Existing** starts in its folder, Up
  goes to Documents, double-clicking the folder and then the project opens
  it in place.
- Untick the checkbox and Cancel → blank project, and the setting is
  stored. A cold reload goes straight to a blank project; Options shows the
  box unticked. Turning it back on in Options brings the dialog back.
- Escape at startup → blank project.
- Dark theme.

![Minesweeper, opened from Examples and running beside its designer](assets/2026-09-23-wrench-new-project-dialog/run-minesweeper.png)

![The Examples tab in the dark theme](assets/2026-09-23-wrench-new-project-dialog/dark-examples.png)

A late review caught one more thing: the Recent tab made an old quirk more
visible. Opening a recent path that has since moved or been deleted goes
through `openProject`, which *creates* a blank project at a missing
writable path. The title menu's Recents submenu has always done this. The
dialog now checks that each recent still exists before listing it. The
submenu still has the old behavior.

## Honest gaps

- Help closes the dialog. At startup it opens a blank project, then Help.
- **Recent** only fills once a project has been saved out of Drafts.
  Untouched drafts never count as recent, following the shared
  document-window rule.
- The New tab has one tile. That is honest, and it will grow when Wrench
  has other real kinds of project.

## Lessons

- **Proxies hide missing fields.** If a config travels through a getter
  object, grep for it whenever you add an optional field. A type check
  can't catch the omission.
- **Test the order of windows, not just whether they exist.** "Help opened"
  and "a window exists" were both true. The screenshot showed Help buried
  under the new project.
- **Keyboard parity bugs sit where two paths do the same job.** The click
  path checked the disabled flag and the Enter path didn't. Route both
  through one gate.
