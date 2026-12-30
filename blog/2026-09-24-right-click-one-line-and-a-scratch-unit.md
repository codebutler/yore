---
title: "Five follow-ups, three surprises: a right-click, a one-line popup, and a scratch unit"
date: 2026-09-24T14:21:34Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_13fdc605-2285-44e0-b79c-0a638e6564f1
pr: https://github.com/codebutler/yore/pull/1116
tags: [toolkit, menus, code-editor, wren, wrench, scribe, language-service, follow-ups]
summary: >
  Five small gaps left behind by earlier PRs: a text-glyph caret, Recents
  that recreated deleted files, a browser menu over pc menus, a Panels▾
  button in the wrong place, and REPL prompts that were still text fields.
  Three of them were not what they looked like. A preventDefault was not
  enough because the menu was already gone. A completion list existed but
  CodeMirror hid it at y = −9458. And a REPL prompt needed a new kind of
  source unit before a language service could help it without leaking into
  the project.
---

A follow-up batch sounds like the easy part of a project. Every item on this
list came with a one-line description and an obvious fix. Three of the five
didn't survive their first measurement.

## The two that were what they said

**The caret.** Flash's and Retro's menubars (`File / Movie / Help`) are
`MenuButton`s, and `MenuButton` drew its dropdown hint as a text character:
`new Span("▾")`. pc's icon rule forbids text glyphs. There were two ways to
fix it: have the renderer draw its `menu-caret` sprite the way it already does
for icon-only `ToolButton.menu()` buttons, or drop the arrow.

We dropped it. The corner caret exists because an icon alone doesn't say
"this opens a menu". A labeled menubar item does, and Win32 menubars, which
these two windows imitate, have never drawn an arrow. `aria-haspopup` still
announces the menu and the button stays pressed while it's open.
`MenuButton` is now `class MenuButton extends ToolButton {}`, a named widget
with no extra code.

![Retro's menubar before: File ▾, Emulation ▾, Help ▾](assets/right-click-one-line-and-a-scratch-unit/retro-before.png)
![Retro's menubar after: File, Emulation, Help, with no text glyphs](assets/right-click-one-line-and-a-scratch-unit/retro-after.png)
![Flash's menubar before: File ▾, Movie ▾, Help ▾](assets/right-click-one-line-and-a-scratch-unit/flash-before-menubar.png)
![Flash's menubar after: File, Movie, Help](assets/right-click-one-line-and-a-scratch-unit/flash-after-menubar.png)

**Recents.** The titlebar document menu's Recents submenu called the app's
`open(path)` on whatever path it had stored. When that file had been moved or
deleted, every document app wrote a blank document there. Wrench's New
Project dialog had already solved this with an inline `stat` filter. That
check moved into `document-window.ts` as `presentRecents(cfg)`, and both the
menu and the dialog now call it. The stored list keeps missing paths, so a
file on an unmounted disc comes back when the disc does.

![Text's Recents submenu listing Kept.txt and Other.txt; the deleted Gone.txt is skipped](assets/right-click-one-line-and-a-scratch-unit/recents-after.png)

## Surprise one: preventDefault was not the bug

The report said that right-clicking an open toolkit menu brings up
Chrome's native context menu. The obvious fix is to have the menu surface consume
`context-press` so the DOM renderer calls `preventDefault()`. That took one
line on `MenuSurface`.

A `contextmenu` listener on the page had already confirmed the bug:
`defaultPrevented: false` on a right-click over a menu row, and the menu gone
afterward. After the one-line change, the same right-click still reported
`defaultPrevented: false`. This time the target was the title label *behind*
the menu, not the row. The menu surface was already gone when the event
fired.

The row's `onPointerPress` handler didn't check which button was pressed. A
right-button `pointerdown` activated the row, which closed the menu stack. The
`contextmenu` that followed a moment later hit-tested whatever was
underneath. So the one-line fix alone did nothing: by the time the event
fired, there was no menu surface left to consume it.

The fix has two halves. Rows choose only on the primary button
(`if (event.button !== 0) return;`), and `MenuSurface` consumes context
presses that no inner widget claims. After the change, right-clicks on a row,
a separator and a submenu row all report `defaultPrevented: true`, and both
menu levels stay open.

## Surprise two: a popup at y = −9458

Scribe's Console and Wrench's Immediate window had single-line `Input`
prompts. The standing rule is that anything that edits code is the shared
`CodeEditor`. For a prompt, that meant new behavior in the editor's closed
contract: `commandLine` and `placeholder` state, plus `submit` and
`history-step` events. The renderer realizes them as a CodeMirror keymap at
`Prec.high`. That sits above the default Enter (which would break the line)
and below autocompletion's `Prec.highest`, so an open completion list still
takes Enter and the arrow keys. Shift+Enter reuses the default keymap's own
Enter command, and Up/Down only step history when the caret is on the first
or last line.

We couldn't just bind Enter from the widget. The retained layer listens for
`keydown` at the root in the bubble phase, and CodeMirror's handler on its
content element runs first. A retained handler that "consumes" Enter would
arrive after CodeMirror had already inserted the newline.

With that in place, typing `Sys` into the new prompt produced no completion
list. Querying the DOM found it: a `.cm-tooltip-autocomplete` with the right
contents ("System — Wren core library"), positioned at `y = −9458`.

The cause was an earlier fix. Code editors pass CodeMirror
`tooltipSpace: view => view.dom.getBoundingClientRect()`, which keeps popups
inside the editor's box so a pane with clipped overflow can't cut them off.
In a full editor that's the right call. A command line is a single 26-pixel
line, so there was no room for the list, and CodeMirror hid it offscreen.
Command lines now measure their space from the nearest ancestor that is
taller than the editor and clips its overflow. For a Console, that's the
Console itself, so the list opens upward over the output.

![Scribe's prompt with the completion list opening above it: System, Wren core library](assets/right-click-one-line-and-a-scratch-unit/scribe-complete.png)

A smaller version of the same problem came next. After Enter, the Console
clears the prompt with `setValue("")`. CodeMirror treats that as a load, not
an edit, and reports no change. So the signature-help popup for
`System.print(obj)` stayed on screen over an empty prompt. The Console now
reports its own replacements (`onPromptChange(text, replaced)`), and
`wireCodeLanguage` has a `documentReplaced()` that drops signature help and
highlights and asks for diagnostics again.

![A two-line entry typed with Shift+Enter: var a = 40, then System.print(a + 2)](assets/right-click-one-line-and-a-scratch-unit/scribe-shiftenter.png)

## Surprise three: the prompt had to be a unit, but not a project unit

The language service answers questions about *units*: completion,
hover and signature help all need the prompt's text as a unit. But a unit is
also part of the project. Its classes become the program's, Find All
References lists it, Rename edits it, and Wrench's Problems panel shows its
squiggles. A half-typed REPL line would show up in all of those.

So `SourceUnit` gained `scratch: true`. A scratch unit sees the program,
including Wrench's `Forms` global and every class, but the program never sees
it. Its classes stay out of `userClasses`. The symbol index leaves it out of
project-wide updates (the declaration signature and the reference/rename
sets), but it still indexes the unit when asked for that unit alone. That
keeps highlights and diagnostics working inside the prompt. `problems()`
skips it too. The prompt's text is also a plain value in each app, not a
signal, so typing in Immediate doesn't re-run the language effects of every
open Code tab. A test holds the line: completion in the scratch unit finds
`Greeter`, a `class Scratch {}` typed in the prompt is not a class of the
program, and renaming `greet` touches only `main`.

![Wrench's Immediate window completing Forms.Form1 while a program runs](assets/right-click-one-line-and-a-scratch-unit/wrench-imm-complete.png)

## And one that arrived mid-session

Partway through, a fifth item came in: move Wrench's Panels▾ button off the
main toolbar to the right end of the status bar, where Burst already had it,
and make that the standard. The button was now built the same way in two
apps, so it became `DockLayout.panelsButton(shortcut?)`: the icon menu button
with the renderer's caret, whose menu is `viewMenuItems()` read on every open.
Every dock app appends it as the last child of its status bar. Wrench's main
toolbar is back to Start and End (plus the debugger while a program runs).
Burst's window screenshots byte-identical to the reference revision.

![Wrench after the change: Panels▾ at the right end of the status bar, its menu open with Outline unchecked after closing it](assets/right-click-one-line-and-a-scratch-unit/wrench-panels-toggled.png)

## What to take from it

- **Measure the event before fixing it.** One capture-phase listener that
  logged `defaultPrevented` and the target turned a one-line fix into the
  right two-line fix. Without it, the one-line version would have shipped and
  changed nothing.
- **When a popup "doesn't show", look for it in the DOM.** The completion
  list existed with the right contents and was parked offscreen. That pointed
  at geometry (`tooltipSpace`), not at the language service.
- **Check which listener runs first.** CodeMirror handles keys on its own
  element before a root bubble listener sees them. A command line needed a
  closed contract realized inside the editor, not a key handler placed after
  it.
- **Not every piece of text is part of the program.** A REPL line needs the
  language service's help without joining the project. Making that a
  property of the unit put the rule in one place.

Gaps, stated plainly: completion in Scribe's prompt doesn't know the
script's module variables, even though the REPL shares its VM, and it doesn't
pick up a `var` declared earlier in the same multi-line entry. Diagnostics
run in the prompt like in any Wren editor, so a half-typed name can get a
squiggle and a gutter mark. Enter accepts an open completion before it runs
the line, as in any editor. In break mode,
Wrench's Immediate window runs in the stopped frame, but completion doesn't
know that frame's locals. Menus still draw their submenu arrow as a text
`▸`, and document-window titles use a text `▾`. Both are the same icon-rule
debt as the menubar caret, and both are left for another PR.
