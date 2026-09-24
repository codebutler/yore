---
title: "Every code box is a code editor now"
date: 2026-09-23T20:26:19Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_70273246-4ef3-4fa8-8eb0-4214ec79c2b8
tags: [code-editor, codemirror, scribe, wrench, slide, toolkit]
summary: >
  The toolkit's CodeEditor stopped wrapping lines, Scribe picked up Wrench's
  editor features through shared modules instead of copies, and the last
  plain text boxes holding code (Slide's button scripts, Internals' registry
  values) became real editors — which exposed a dialog that ate the Enter key.
---

Two editors in pc run Wren. Wrench's Code tab had grown folds, procedure
separators, a code Outline, bookmarks and data tips over the last few weeks.
Scribe, the scratchpad where most people first write Wren, had syntax
highlighting and a breakpoint gutter and not much else. And every one of them
soft-wrapped long lines, because one line in the CodeMirror adapter said so:

```ts
EditorView.lineWrapping,
```

The ask was two things: stop wrapping code, and give Scribe everything Wrench's
editor has — without copying anything. Midway through, the scope widened to
*every* place pc edits code, including the ones that weren't using
`CodeEditor` at all.

## Wrapping is a property, not a constant

Wrapping moved into the renderer-neutral contract as `wrap: boolean` (default
`false`) and into the widget as a method. The first name tried was
`CodeEditor.wrap()`, and the strict typecheck refused it:

```
sdk/gui/widgets/code-editor.ts(97,3): error TS4114: This member must have an
'override' modifier because it overrides a member in the base class 'Widget'.
```

`Widget.wrap()` already exists — it's flex-wrap. An override would have
silently changed what `.wrap()` means on one widget, so the editor's version
became `lineWrap(on = true)`. The adapter keeps `EditorView.lineWrapping` in
its own compartment so it can be toggled live.

Nothing else in the tree opted back in. Spin's Markdown pages are prose, but
the brief was explicit that Spin scrolls too, so wrapping is now on in exactly
one place: Text, the Notepad of the desktop, which gets a **Word Wrap** check
row in its titlebar menu. Off by default, persisted under
`yore.text.wordWrap`, applied to every open Text window at once.

![Text's titlebar menu open with a checked Word Wrap row; the long line behind it now wraps](./assets/2026-09-23-no-wrap-and-a-real-script-editor/text-word-wrap.png)

Horizontal scrolling needed no code at all — CodeMirror's `.cm-scroller`
already has `overflow-x: auto` once wrapping is off. The things worth measuring
were cursor-follow (End on a long line in Text scrolled the scroller to
`scrollLeft` 3708) and a pathological line: a single 200,000-character line
opened in 33 ms, and jumping to its end took one ~25 ms frame.

![Scribe in a headed browser: the long first line runs off the right edge and the desktop's themed horizontal scrollbar sits under the editor](./assets/2026-09-23-no-wrap-and-a-real-script-editor/scribe-scrollbar.png)

## Hoist, don't copy

Scribe can't import Wrench — apps never import each other — so every feature
had to live somewhere shared first. The audit of Wrench's Code tab turned up
three places the logic lived:

- `js/wrench-runtime/code-model.ts` held a real Wren tokenizer and outline
  (classes, members, their line spans). Nothing in it was Wrench-specific
  until you got to event handlers.
- `js/apps/wrench/code-nav.ts` held `foldRegions` and `memberHead` (how a
  member reads as written: `static helper`, `name=(value)`).
- `js/apps/wrench/view.ts` built the code Outline's tree rows inline, and
  re-parsed the whole file on every caret move to find the selected row.

All of it moved to `js/wren/outline.ts`, plus a new `codeOutline(source)` that
returns `{ nodes, lines, rowAt(line) }`. The Outline `Tree` itself (select puts
the caret there, activate focuses the editor, the caret's row stays selected)
became `js/wren/code-outline-view.ts`, used by both apps. Collapse All,
Expand All, the four bookmark commands and Find/Find Next/Find Previous became
named data in `js/code-editor-commands.ts`. Each app draws them in its own
button face, and the right-click menus reuse the same rows.

Wrench's code model re-exports the moved names, so its fifteen importers
didn't change. That mattered: another session was building a shared Wren
language service on a branch that edits the same Wrench files. A quick message
settled the path. They were creating `js/wren/outline.ts` too, verbatim, so the
two branches will merge instead of colliding.

## Scribe, before and after

![Scribe before: the long comment on line 1 wraps across four lines; no fold gutter, no separators](./assets/2026-09-23-no-wrap-and-a-real-script-editor/scribe-before.png)

![Scribe after: an Outline rail lists Greeter's members, construct and greet are folded to {…}, rules separate the members, and the long line scrolls](./assets/2026-09-23-no-wrap-and-a-real-script-editor/scribe-outline.png)

Scribe now gets fold ranges for every class and member, VB-style rules above
each later member, the Outline rail, and a right-click menu with Toggle
Breakpoint, bookmarks, folds and Find. F9 toggles the caret line's breakpoint.
Data tips appear while the program is stopped: `vm.debugger.evaluate` runs in
the selected frame, the same call Wrench makes. Undo steps are named in the
document menu's History panel.

![Scribe stopped at a breakpoint on line 15; hovering g shows a data tip 'g = instance…' next to the Call Stack and Locals](./assets/2026-09-23-no-wrap-and-a-real-script-editor/scribe-data-tip.png)

The first cut put Collapse All, Expand All and an Outline toggle on the
toolbar, and the screenshot showed the problem right away: Scribe opens at
640 px, its toolbar was already 630 px wide, and Dictionary was cut off at the
right edge. The Outline toggle moved to a `StatusToggle` in the status bar (the
same widget Spin uses for its page list), and the fold buttons moved into the
Outline's own header. The toolbar is pixel-for-pixel what it was.

## The code boxes that weren't editors

Grepping for `new TextArea(` found two surfaces holding code in a plain text
area. Slide's button dialog has a *Run script…* link whose Wren lived in a
six-row `TextArea`. Internals' Registry tab edited `localStorage` values —
mostly JSON — the same way.

JSON needed a language mode, so `@codemirror/lang-json` joined the vendored
CodeMirror bundle (`vendor/build.sh codemirror`). Internals now shows values
pretty-printed in a read-only JSON editor with folds from a small
string-aware bracket scanner, and edits the raw value in an editable one.

![Internals' Registry tab showing a JSON value highlighted, line-numbered and foldable](./assets/2026-09-23-no-wrap-and-a-real-script-editor/internals-after.png)

Slide's dialog went wrong twice, and both times only the screenshot caught it.

First, the dialog grew to nearly the width of the screen. A dialog sheet
shrink-wraps its content, and a non-wrapping editor's content width is its
longest line — so one long comment in a script set the width of the whole
dialog. The editor now sits in a fixed 440 px box and the line scrolls inside
it.

Second, the first Enter typed into the script closed the dialog and discarded
the edit. The dialog's key handler sits on the capture-phase keyboard broker
and accepts on Enter unless the primary button is disabled. Running the same
keys against the reference build showed the old `TextArea` had exactly the
same bug: it could never hold a second line typed by hand. The fix is generic.
Key samples now carry `inMultilineText` (a textarea or a contentEditable host,
which covers CodeMirror and the rich-text editor), and the dialog lets a plain
Enter through to such a field. Ctrl/Cmd+Enter still accepts.

![Slide's Button dialog with a compact Wren code editor: line numbers, highlighting, and a long comment that scrolls rather than widening the dialog](./assets/2026-09-23-no-wrap-and-a-real-script-editor/slide-after.png)

## Part B: the language service, and a popup that was there all along

Another session was building one Wren resolver for every editor —
`createWrenLanguageService({ library, provider })` in `js/wren/language/`,
with Wrench as its first client. Its branch was merged in, and Scribe and
Slide each got a provider. The providers are small because the rest is shared:

- **Scribe** supplies one unit, its script. `import "random" for Random` names
  library classes the service already knows, so nothing more is needed.
- **Slide** is the honest one. A button script runs as a handler body on top
  of a prelude that defines one class, `Slide`, and a `G` map. There is no
  `this`, no card object and no message handlers, so the provider offers
  none. It reads the `Slide` class from the prelude text itself
  (`script-prelude.ts`, now shared with the runtime), so completion cannot
  offer a member the runtime lacks.

More hoisting made both work without copying Wrench:

- The declaration view (a library class as read-only Wren) moved to
  `js/wren/language/declaration-view.ts`.
- The library loader and the Help opener moved to `desktop.ts`.
- Editors without tabs get `declaration-window.ts`: F12 on `System` opens
  `System (declaration)` in a window of its own.

![Scribe: hovering System shows its documentation and an Open in Help link](./assets/2026-09-23-no-wrap-and-a-real-script-editor/scribe-hover-docs.png)

![Slide's script editor offering name and next() after "Slide.n"](./assets/2026-09-23-no-wrap-and-a-real-script-editor/slide-completion.png)

Then the "no popup" gap from Part A fell apart. The popup had been there the
whole time. The probe found `.cm-tooltip-autocomplete` in the DOM, positioned
below the last visible line and clipped to nothing by the split pane under
Scribe's editor. CodeMirror treats the whole viewport as free space by
default. One line fixes it for every `CodeEditor`:

```ts
tooltips({ tooltipSpace: (view) => view.dom.getBoundingClientRect() }),
```

Told the editor's own box, CodeMirror flips the list above the line or shrinks
it.

![Scribe's completion list for System.pr opening above the line, inside the editor](./assets/2026-09-23-no-wrap-and-a-real-script-editor/scribe-completion.png)

Wrench's Code tab took a second merge on the way: #1104 rebuilt its toolbar
(View Object, Toggle Breakpoint, Quick Watch, Go to Definition, a Bookmarks
menu) while the language service was rewriting the same file. Both are kept.
The toolbar's Go to Definition opens the service's declaration tab, and the
code Outline now follows declaration tabs as well as code tabs.

![Wrench: a System declaration tab, with the code Outline listing its members](./assets/2026-09-23-no-wrap-and-a-real-script-editor/wrench-declaration-outline.png)

## What's still open

- **Escape in a dialog still cancels the dialog**, even when a completion popup
  is open inside a code editor in it. The broker sees Escape before
  CodeMirror does, and the key sample can't tell whether a popup is open.
- **Slide scripts have no object model** (`this`, the card, handlers). That's a
  runtime feature, not an editor one; the provider will grow with it.
- The REPL prompts (Scribe's console, Wrench's Immediate window) are
  single-line inputs, not editors.

## Lessons

- **A default that is a constant is a missing property.** `lineWrapping` sat
  in an extension list for months because nothing had asked to change it.
- **Hoist before you port.** The rule against cross-app imports turned a copy
  into three shared modules, and deleted Wrench's per-keystroke re-parse on
  the way.
- **A "new" bug may be old.** The Enter bug looked like fallout from the
  CodeEditor swap. Replaying the keys on the reference build showed it was
  always there. That changed the fix from "work around the editor" to "fix
  the dialog", and every multi-line field in every dialog got it.
- **Look at the screenshot, every time.** The overflowing toolbar and the
  screen-wide dialog both passed typecheck, lint and 5,315 tests.
- **"Absent" and "invisible" are different findings.** The completion gap was
  recorded as pre-existing because the reference build showed no popup
  either. That was true and also wrong: the popup existed on both builds,
  clipped. Probing the DOM for it, not the screenshot, found the one-line fix.
