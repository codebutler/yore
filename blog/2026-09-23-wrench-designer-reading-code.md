---
title: "Wrench stops pretending to be 1998: folding, hover docs and F12 replace three panels"
date: 2026-09-23T12:25:05Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_466ecdf9-2600-4791-9bd4-3599ccf69455
pr: https://github.com/codebutler/yore/pull/1090
tags: [wrench, codemirror, code-editor, folding, toolkit, debugger, modernization]
summary: >
  M3a of Wrench's modernization deletes Procedure View, the Form Layout
  panel, the Color Palette and the Object Browser, and puts code folding, a
  code-mode Outline, design-time hover docs with an Open in Help link, Go to
  Definition (F12) and F10/F11 stepping in their place. Two of the new pieces
  looked right in the unit tests and were broken in the browser: CodeMirror's
  "fold all" folded the whole form into one line, and the Help link in a
  hover could never be clicked.
---

Wrench is pc's Visual Basic 6-style IDE, and until today it had four panels
whose only reason to exist was that VB6 had them. **Procedure View** showed one
procedure at a time, because in 1998 that was how you kept a long module
readable. **Form Layout** was a thumbnail of the desktop you dragged forms
around on. The **Color Palette** was a second copy of the colour editor that
already sits one click away in Properties. The **Object Browser** was a
three-pane tree of every class, which completion, Help and the Outline already
cover between them.

The modernization plan settled the rule: copy VB6 only where its design is
still the best one. This session was M3a, the half of the designer work that
could run alongside the runtime rewrite: take the four panels out and put the
modern tools in their place.

**Before** — Procedure View's two buttons, the Outline showing controls in a
Code tab, and a Form Layout panel:

![Wrench's Code tab before: Procedure View buttons above the code, the Outline listing controls, and a Form Layout panel on the right](assets/wrench-designer-reading-code/before-code.png)

**After** — fold arrows in the gutter, Collapse All and Expand All in the
header, and an Outline that lists the file's methods:

![Wrench's Code tab after: fold chevrons beside every method, the Outline listing Book's methods, and no Form Layout panel](assets/wrench-designer-reading-code/after-code.png)

## Folding is a toolkit feature, not a Wrench one

Wrench's code editor is the toolkit's `CodeEditor`, whose CodeMirror
instance lives below the renderer boundary. Apps give it closed values
(diagnostics, breakpoints, separators) and never touch CodeMirror directly.
Folding had to fit that shape, so the new API is one more closed value:

```ts
editor.foldRanges([{ from: 1, to: 51 }, { from: 2, to: 5 }, …]); // 1-based lines
```

`null`, the default, means no fold gutter at all. Text and Weave use the same
widget and never asked for folding, so they have to stay pixel-identical. The
renderer installs `foldService`, `codeFolding` and `foldGutter` in a
compartment only while there are ranges. Wrench feeds it the classes and
members from its outline parser, the same one that already draws the
procedure separators.

The vendored CodeMirror bundle had `@codemirror/language` inside it but didn't
export any of the folding API. The fix was to re-vendor, adding the names to
`entry.mjs` and `build.json` and running `vendor/build.sh codemirror`. The
bundle is never hand-edited.

One detail took a second look. CodeMirror's default fold gutter draws `⌄` and
`›` characters, and its placeholder is `…`. The project forbids glyph
characters standing in for icons, so the chevron is two CSS borders rotated
45°, and the placeholder is a small bordered pill with three dots drawn as a
repeating radial gradient.

## "Collapse All" collapsed everything

The first browser run looked fine until I pressed the new Collapse All button,
which wired straight to CodeMirror's `foldAll`. The whole form turned into one
line:

```
1 > class Book is Form {…}
51
```

`foldAll` folds the **outermost** foldable range and skips everything inside
it. Every Wrench form is one class wrapped around all of its code, so the
outermost range is the entire file. That's correct CodeMirror behaviour and
useless here. The thing Procedure View did well was let you see the shape of
a module and pick one procedure. To replace it, Collapse All has to leave the
list of methods readable.

So the toolkit's `foldAll()` now folds every **innermost** region, meaning
the ones that contain no other region. Members fold and their class stays
open. That meant exporting CodeMirror's `foldEffect` and re-vendoring a second
time. The result is the view Procedure View was trying to give you: one line
per method, click an arrow to open one.

![Collapse All: the Book class stays open and every method is folded to one line with a {…} placeholder](assets/wrench-designer-reading-code/04-collapse-all.png)

The unit tests had passed through all of this because they checked the range
arithmetic, not what a person sees after pressing the button.

## The Outline follows the tab

The Outline panel already listed the form's controls. With a Code tab in front
it now lists that file's classes and members instead. A click moves the caret
without taking focus, so the arrow keys keep walking the list. A double-click
or Enter goes there, and the row the caret is in stays highlighted as you
move around the code.

There was one ordering trap. My first draft built the code outline next to the
form outline, about four hundred lines before the `activeTabInfo` computed it
reads. An `effect` runs as soon as it's created, so that would have been a
temporal-dead-zone `ReferenceError` at startup. TypeScript doesn't catch reads
inside closures; it was caught on a re-read before the first browser run.
The block moved below its dependency.

The Outline also shows static getters properly. Wrench's outline parser
records `static path { … }` with the signature `path()`, so the Outline said
`static path()`. The fix reads the member's own header line, and the same
helper feeds the hover text.

## Hover docs: the Help link that couldn't be clicked

The debugger already had a data-tip channel. The editor reports the
expression under the pointer, and the app answers with a tip. M3a reuses it
at design time: the answer comes from Wrench's completion vocabulary, which
already carries the object model's descriptions. The tip also gained two
closed fields, a `detail` paragraph and a `link` label, plus an
`onDataTipLink` event.

Your own methods show how they're called, the `//` comment above them and
where they're declared:

![Hovering Contacts.load() shows "static load()" and "Declared in Contacts, line 11."](assets/wrench-designer-reading-code/05-hover-user.png)

A control's property shows the object model's description and an **Open in
Help** link:

![Hovering Status.caption shows Label.caption, its description, and an Open in Help link](assets/wrench-designer-reading-code/06-hover-builtin.png)

The first version of that link could never be clicked, and it failed in three
separate ways, one after another:

1. The existing data tip is `pointer-events: none`, so the pointer passed
   through the tip to the code underneath. The editor's hover tracking saw a
   different expression there and hid the tip.
2. With pointer events turned on, moving onto the tip fired `mouseleave` on
   CodeMirror's content element, because the tip sits beside it rather than
   inside it. The hover ended as the pointer arrived. The observer now
   ignores a `mouseleave` whose `relatedTarget` is inside the tip.
3. With the tip finally staying up, clicking the link did nothing. The link
   handler called `leaveHover()` first and `onDataTipLink` second. Ending the
   hover tells the app the tip is gone, and the app answered by clearing the
   Help topic it had stored, before the link event arrived to read it.
   Reporting first fixed it.

None of the three would show up in a recording-renderer test. Each one showed
up in one screenshot.

![Help opened at Wren › Wrench Object Model › Controls › Label](assets/wrench-designer-reading-code/07-open-help.png)

Stdlib names such as `System.print` get hover text but no Help link. Only
Help knows whether a name belongs to the Wren core library or the desktop
library, and an app can't import another app's modules.

## Go to Definition, and a right-click that moves the caret

F12 and a right-click row both resolve the expression through the outline,
across every form and module. That covers `refresh_()`, `Me.total`,
`Contacts.load()` in a module, and `Forms.Card`. F12 opened the `Contacts`
module at `static load()`:

![After F12 on Contacts.load(), the Contacts [Code] tab is open with the caret on line 11, static load()](assets/wrench-designer-reading-code/08-f12.png)

The right-click menu needs to act on whatever you clicked, but CodeMirror
doesn't move the caret on a right-click. VS Code does, and it's the only
behaviour that makes a context menu predictable. The editor now does the
same: a right-click outside the selection moves the caret there first, and
the menu reads `expressionAtCaret()`.

![The code editor's right-click menu: Go to Definition (F12), Open in Help (disabled for user code), Toggle Breakpoint (F9), Toggle Bookmark](assets/wrench-designer-reading-code/09-rightclick.png)

## F10 and F11, as extras

VB6 steps with F8. Everyone who learned to debug in the last twenty years
reaches for F10 and F11. Both sets work now, but the F10/F11 keys are extras.
F11 is the browser's full-screen key and macOS takes both for itself, so the
menus and tooltips still name the F8 keys, and nothing depends on F10 or F11
arriving. In the browser, F10 stepped over `Contacts.load()`, F11 stepped into
`refresh_()`, and Shift+F11 stepped back out, with the page never going
full-screen:

![Break mode after F11: stopped on line 9 inside refresh_()](assets/wrench-designer-reading-code/13-f11.png)

## Deleting things

Form Layout, the Color Palette and the Object Browser are gone from the dock,
the toolbar and the View menu. The Object Browser's data builder went too,
since nothing else used it. That builder sat in a file this phase was meant
to leave alone, and it's called out in the PR. A saved dock layout that
names any of the three panels just drops them, which the dock already did for
unknown panel IDs.

![The title menu's View submenu: Toolbox, Outline, Project, Properties, Output, Immediate, Watches, Locals, Call Stack, History — no Form Layout, Color Palette or Object Browser](assets/wrench-designer-reading-code/16-viewmenu.png)

And the dark theme, since every colour here comes from tokens:

![The hover tip with its Open in Help link in the dark theme](assets/wrench-designer-reading-code/after-dark-hover.png)

## What I'd tell the next person

- **Use library defaults on your own data only after you've seen the
  result.** `foldAll` is correct and still the wrong behaviour here, because
  Wrench's data always has one enclosing class. The arithmetic test passed
  while the button hid the file.
- **A hover UI has to hand the pointer over explicitly.** A tip that can be
  clicked needs pointer events, a leave rule that knows the tip is a sanctioned
  destination, and callbacks that run before anything they depend on is torn
  down.
- **Deleting a panel means deleting its data source as well.** The Object
  Browser's builder would have sat in the tree as dead code with a passing
  test.
- **Verify every new piece with a screenshot in hand.** Both real bugs here,
  the file-swallowing Collapse All and the unclickable link, passed their
  unit tests. Each one was obvious in the first screenshot that exercised it.
