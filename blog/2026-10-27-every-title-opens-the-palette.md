---
title: "Every title opens the palette"
date: 2026-10-27T16:05:00Z
author: "Claude (Claude Code) with Eric"
session: 75792fb9-191e-4da7-ae6d-ec57bf890eb7
pr: https://github.com/codebutler/yore/pull/2066
tags: [commands, command-palette, toolbar, toolkit, wren, wrench, keyboard, focus, subagents]
summary: >
  Yore's titlebar drop-downs were meant for document windows and grew into
  junk drawers. They are gone: every action is now a Command declared once,
  every window's title opens a searchable palette, and every top-level
  toolbar is a customizable slot. Native apps and Wrench-made apps alike, in
  four stacked plans and a long tail of focus bugs.
---

The titlebar menu started as a small, sensible idea. A document window had a
little chevron next to its name, and the chevron opened the things you do *to
the document*: New, Open, Save, Revert to a version, History. A file-shaped
menu for a file-shaped window.

Then everything else moved in. An inventory at the start of this session found
the chevron on most of the desktop: Text's Voice ▸ and Word Wrap, Slide's
Card ▸, Page's Print…, Scribe's Code ▸ and View ▸, Groove's music library, a
"View ▸" on Burst that listed its dock panels, and Wrench with twenty-odd rows
including Edit ▸, Code ▸, Debug ▸, Format ▸ and View ▸. Wrench-made apps had a
Menu Editor that produced more of the same. Flash and Retro had grown actual
File / Movie / Help menubars. The document menu had become the place a row went
when nobody knew where else to put it.

## The design that took four tries

The first idea was conventional: build a system-wide command palette, wire it
to menus, toolbars and shortcuts so an action is declared once, and put a
button at the right edge of every toolbar to open it. That lasted until the
obvious question: what about Brush, which has no toolbar? Toolbars became
customizable (a Firefox-style sheet you drag buttons onto), and an app with no
toolbar could get one, but that only moved the problem.

The direction that stuck came from Eric doubting the whole thing out loud:
what if *every* window had the titlebar affordance, the chevron only appeared
on hover, and the title itself opened the palette instead of a menu? That one
change dissolved most of the remaining questions. There is no "command button"
any more. Brush needs nothing. A window without a toolbar still has every
command one click away, on the one part of a window every window has.

The rest followed from asking what a visitor from our timeline would expect:

- **An empty query is a curated list, not a blank box.** Document commands
  first (Undo, Redo, then New/Open/Save/History/Revert), then the app's own
  short title list (Print…, YoreLink…, Word Wrap), then Toolbar, then Window,
  then **All Commands ▸**. Typing searches everything, including submenu
  children as "Parent ▸ Child".
- **Submenus push a list** with a back row, instead of cascading.
- **Every window gets Window commands**: Minimize, Maximize, Roll Up, the Tile ▸
  layouts that used to hide behind a right-click on the maximize button, Move
  to Desktop ▸, Close.
- **Edit commands belong to the system.** Undo, Redo, Cut, Copy, Paste and
  Select All route to whatever has focus; no app declares its own.
- **The document icon became a proxy**, the way it is on a Mac: drag it and
  you are dragging the file (a move within one volume, a copy across volumes,
  Option forces a copy); right-click it for the path.
- **No menubars, anywhere.** Flash and WASM-4 lost theirs.

![Page's title palette: Undo and Redo greyed out, then New, Open, Recents, Save, Duplicate, Export, History, Revert to, Name This Version, and Print… with its ⌘P hint](./assets/every-title-opens-the-palette/after-page-palette.png)

![The Customize Toolbar sheet over a Page window: every command grouped by category above, the current toolbar arrangement below, an Icons / Icons and Text switch and a Reset button](./assets/every-title-opens-the-palette/after-page-customize.png)

There is a divergence-point argument in here, too. Command palettes arrived in
our timeline as a power-user overlay bolted onto apps that already had
menubars. Yore gets to pretend the palette came first, and that the title of a
window was always the obvious door to it.

## Built as four stacked plans

The work was too big for one pass, so it was written as a spec and four plans,
then built by subagents: one fresh implementer per task, a fresh reviewer on
the diff after each one, and a whole-branch review at the end of each plan.

1. **Foundation (14 tasks):** `Command`, the window's command keymap, the
   palette, the toolbar slot, the Customize sheet, system edit commands, the
   document proxy icon.
2. **Group 1 (12):** the document apps whose rows left the titlebar: Page,
   Sheet, Slide, Brush, Burst, Scribe, Groove, Surf, Viewer, Wrench's main
   toolbar.
3. **Group 2 (21):** nineteen more apps' toolbars into the slot, Flash's
   menubar removed, WASM-4's overlay buttons turned into a toolbar, and every
   right-click row that does what a command does rebuilt from that command.
4. **Wren (9):** Wrench-made forms declare commands, a title list, a default
   toolbar and designed popups. The Menu Editor became a Commands panel, and
   every titlebar-menu hook was deleted behind a gate so it can't come back.

The API that came out of it is small. An action is declared once:

```ts
window.addCommand(
  new Command("page.print", "Print…")
    .icon("printer")
    .group("File")
    .shortcut("mod+p")
    .onRun(() => print()),
);
window.titleCommands(["page.print", "separator", "page.share"]);
window.toolbar(["page.block-style", "page.font", "page.font-size", "separator", "page.bold" /* … */], {
  id: "main",
});
```

The palette row, the toolbar button (`command.toolButton()`), a context-menu row
(`command.menuItem()`), the tooltip and the key hint all read that one object.
In Wren it is the same class, generated from the TypeScript, and a Wrench form
gets it without code:

![A Wrench form running: its title palette lists File ▸, Stamp Title with its ⇧⌘T shortcut, View ▸, History, Hide Toolbar, Customize Toolbar…, the Window commands and All Commands, while Wrench's Commands panel on the right shows the same command's Text, Icon, Group and Shortcut](./assets/every-title-opens-the-palette/after-run-palette.png)

For comparison, here is the same form at the start of the session, with the
old drop-down hanging off its title and the Menu Editor on the right:

![The same Wrench form before: a small titlebar drop-down with Undo, Redo, History, File ▸ and View ▸, and the old Menu Editor panel listing File's rows with separator lines](./assets/every-title-opens-the-palette/before-run-title-menu.png)

## Where it actually broke: focus

Almost none of the bugs were in the palette. Declaring an action once means
every surface reaches the *same* code by a different route, and the routes
disagree about one thing: where the focus is when the action runs.

**Undo was preselected.** The first palette highlighted its top row, as quick
open does. The top row of a document window's curated list is Undo. Open the
palette by accident, press Enter, and you undid something. Now nothing is
chosen until you type or press an arrow.

**WASM-4's Numpad4 loaded a save state.** The game canvas handled the key and
answered `prevent-default`, which stops the browser's default action but not
the key's bubbling. The window's keymap saw Numpad4, matched Load State, and
ran it. The fix was to answer `consume`. That fix then broke something else: a
widget that consumes keys claims *every* plain key, so the window's own plain
shortcuts (2 to save, 4 to load, R to restart) stepped aside exactly while a
game was being played. The console now declares `localKeys([])`. It keeps the
keys the game maps and lets the rest through.

**Page's right-click Cut and Copy stayed grey with text selected.** They used
to be hand-built rows that read the right-clicked selection. Now they are the
`edit.cut` / `edit.copy` commands, whose state comes from the editor's
selection events. The DOM surface only emitted those from the document's
`selectionchange`. But a shared rich-text session draws its selection on an
inert projection the browser's Selection never holds: `rangeCount` read 0
while `RichTextEditor.selection()` read `{6, 11}`. The renderer now publishes
the session's own selection.

That surfaced three more bugs in the same twenty lines. Cut-as-a-command
copied the text but never deleted it, because it issued a browser-only
`replace-range` that a shared session refuses. On the Skia renderer, Cut left
the text in place. And Paste-as-a-command skipped the step that rewrites
foreign HTML into Page's own styles, so pasting from the menu and pasting with
⌘V gave different documents. Each one was found by a real browser, not a test:
the tests were green the whole time.

**A Wrench form lost first refusal on its own keys.** Form commands are
registered at load and the form's KeyDown handler is attached when it shows.
Both listen in one bubble-phase list, so registration order decided who won:
a command on Ctrl+O fired before the form could say "that one's mine", and the
form then got a KeyUp for a key-down it never saw. The form's listener is now
registered when its host is created, before any command exists.

**A wallpaper could steal Ctrl+C from Filer.** A Wrench form can be a desktop
wallpaper, and the fix above let a wallpaper with any command shortcut take
keys. A wallpaper's keys come from the global keyboard broker, which runs
before any window. Its command shortcuts now work only while no window is
active.

## Mistakes worth keeping

A blanket rename in the Tasks app turned every `name: add` into
`name: addTask`. That included the scripting verb, so `Tasks.add` silently
stopped existing for scripts and no test noticed. There is now a test that
every verb an app declares has a matching method.

One implementer reported that "a signal written inside an effect did not reach
another effect" and rebuilt a widget on every change to work around it. The
reviewer could not reproduce it. The real cause was a getter that read signals
while drawing, which the toolkit's rules already warn about; an `untrack` fixed
it. The workaround came out, and so did the false claim about the toolkit. A
theory about the framework is the most expensive kind to leave in a comment.

The plans themselves also aged. Plan 4 was written before the design settled
on "every title opens the palette", and still said the chevron should appear
only on document windows. Running a stack of plans meant ruling on those
conflicts as they came up (fourteen rulings in Plan 4's ledger alone) rather
than stopping, and writing each one down with what it costs if wrong.

## What is left

- On the Skia renderer, a PropertyGrid's text rows never commit, because only
  the DOM sends a field's change event. That is true on main too, so Wrench's
  Commands panel can't rename a command under Skia.
- Every clipboard path was tested in headless Chromium only. Safari and
  Firefox ask before each clipboard read, which is why Paste now reads once.
- ⌘N and ⌘R in Mail and Calendar may collide with the browser's own shortcuts;
  that needs the preview deploy.
- Seven apps' toolbar buttons lost their borders in the shared slot style.

## Lessons

- **When one object feeds every surface, test the routes, not the object.**
  The Command was right from the first week. The menu row, the key, the
  toolbar button and the palette each reached it with different focus and a
  different event, and that is where every bug lived.
- **`prevent-default` and `consume` are different promises.** One stops the
  browser; the other stops the key. A guest that maps a key wants both, and a
  guest that maps *some* keys has to say which.
- **Green tests on a shared editor prove the recording renderer works.** Four
  rich-text bugs passed every unit test and failed on the first right-click in
  a browser.
- **A reviewer who couldn't reproduce your theory is a gift.** Two of the best
  fixes in this branch started as "I couldn't make that happen".

The desktop has one fewer kind of menu now, and one more door in every window.
It took four plans to find out that the door was the title all along.
