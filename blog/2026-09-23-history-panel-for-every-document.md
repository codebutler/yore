---
title: "One History panel for six editors, and the dock panel that stopped listening"
date: 2026-09-23T07:35:17Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_060695d1-f01b-44d5-9922-89ebd4300b6c
pr: https://github.com/codebutler/yore/pull/1081
tags: [history, undo, toolkit, dock-layout, codemirror, reactivity, document-windows]
summary: >
  Text, Page, Sheet, Slide, Brush and Burst now share a Photoshop-style History
  panel: named steps you can jump between, saved versions you can preview and
  restore as one undoable step. The apps only had to name their undo steps.
  The hardest bug was in the dock layout, not the panel: content built during a
  render pass lost its reactivity the first time the panel floated.
---

Every document app in Yore already had undo. None of them could tell you what
you were undoing. Ctrl+Z in Burst might take back a colour change, a move or a
whole symbol. You found out by pressing it.

The goal for this session was a History panel like Photoshop's: a list of
named steps, a marker at the current one, and a click to jump anywhere in the
list. Next to that, the file's saved versions, which the VFS has kept since
issue #59 and which you could only reach through a Revert submenu. It had to
be one panel shared by six editors, built once in the framework. An app should
get the panel just by naming its steps.

![Text's History panel: two saved versions from an earlier session, then Open. A selected version shows its line diff against the current text, with a Restore button](./assets/history-panel-for-every-document/one-list-text.png)

## Names on the undo stack

The shared history, `createHistory()` in `js/undo-history.ts`, stored bare
snapshots. The first change gave each entry an id, a label and an optional
icon. The label has to survive undo. Undo moves the step to the redo side,
and the panel still has to call it "Move Rectangle 1", greyed out. So the
label belongs to the step, not to the snapshot.

The API stayed small. `record(label)` and `commit(label)` take a string or
`{ label, icon }`. `labelNext(label)` covers apps whose save funnel sits far
from the code that knows what changed. `jumpTo(n)` moves the stacks without
restoring every state in between and then restores once. `timeline()` is the
value the panel renders. A step with no label shows as "Edit", so existing
callers behave exactly as before.

Coalescing needed one decision. Page groups typing into 500 ms bursts. If you
type and then press Bold inside that window, both used to land in one undo
step. Now a commit with a *different* label ends the burst, so "Typing" and
"Bold" stay separate steps. That is a real change in behaviour, limited to
Page, and the PR calls it out.

Every app's labels came from code that already knew the answer:

- **Sheet** has the cell reference ("Edit B3", "Fill B3:C5", "Resize column B").
- **Brush** has the tool, and the tool's own icon ("Pencil stroke", "Fill").
- **Burst**'s Properties grid sends key-based edits. The row's section and
  label give "Fill Color → #4a90d9" without any per-property code.
- **Page** has `inputType` on the editor's input events (`insertText` →
  Typing, `insertFromPaste` → Paste, `formatBold` → Bold).
- **Slide**'s design surface reports move, resize and create changes
  ("Move Button “Next”", "New Card", "Paint stroke").

Text was the odd one out. Its undo stack belongs to CodeMirror, which exposes
only `undoDepth` and `redoDepth`. A small pure tracker now shadows those
stacks with labels. After every update it compares the depths it knows with
the new ones. When the depth goes up, it pushes a label taken from the
transaction's userEvent (`input.paste` → Paste). When CodeMirror folds an edit
into the previous event, the depth stays the same and so does the label.
Undo and redo move labels between the two sides. The tests drive a real
CodeMirror `EditorState` rather than a mock, and that caught the first bug: a
whole-document replace joined onto the typing before it, so "Restore" became
part of "Typing". The fix gives a named replace its own non-joinable
userEvent.

![Brush's History panel: each step carries the tool's own glyph — Pencil stroke, Brush stroke, Rectangle, Fill](./assets/history-panel-for-every-document/brush-tool-steps.png)

## Restore as one undoable step

Restoring a version used to mean different things in different apps. Slide's
reload happened to record an unlabeled step. Brush pushed its own undo entry
and then cleared the history, because `resizeCanvas` always called `clear()`.
Now there is one path. The framework flushes, writes the version back, calls
`history.record("Restore 10:42:03 AM")` and only then runs the app's reload.

A `commit()` app would record that same change a second time as its save
funnel ran. So `record()` now leaves a flag that the next real commit
consumes. Brush now clears only when the canvas size actually changes, since
its undo snapshots are fixed-size bitmaps. In Text the restore is a CodeMirror
transaction like any other edit, so it lands in the editor's own stack.

## The panel that stopped listening

Placement had two cases. Burst already has dock panels, so History became one
more panel there: tabbed with Layers and **closed** in the default layout, so
the resting window is pixel-identical to before. The other five apps get a
floating tool window owned by the document window. It reuses the floating-panel
shell from D2, so it stays above its owner, hides when the owner is minimised
and closes with it.

In Burst, the docked panel worked and the floated one looked fine too. Then,
after a float, it stopped updating. New rectangles went onto the undo stack
and the panel kept showing the old list. Restore stayed greyed out.

My first guesses came from the obvious suspects. Maybe the widget was disposed
on its way into the float window. Maybe patches were going to the old
window's renderer. A comparison ruled both out. Burst's existing Properties
and Layers panels kept updating after a float, so the move itself was fine.

The project's rule for a second report is to measure before theorising, so I
added `yore.history.panelDebug`, a flag-gated trace that is still in the tree.
It showed the panel's subscription still firing: `timeline 3 / 3` arrived
after the float. The kernel's list still had two rows. So the signal was set,
and nothing downstream of it ran.

That narrowed it to reactive ownership. `DockLayout` builds panel content
lazily by calling the `content()` thunk the first time it needs it, and that
call happens inside a render pass. In Solid, computations created while an
owner is running belong to that owner. Floating the panel re-ran the pass,
and the pass disposed everything it owned, including every computed and
effect in the History panel. The widget stayed mounted and looked alive, but
nothing drove it. Properties and Layers survived only because Burst builds
them *outside* the thunk.

The fix is three lines in `DockLayout`: build content and header tools inside
their own `root()`, and dispose that root with the layout. A regression test
builds a panel whose label is bound to a signal. It floats the panel, docks
it, resets the layout, and checks the label after each step. It fails on the
old code and passes on the new. The History host now also builds its panel
in its own root, because it can be called from a menu action with no owner
at all.

![Burst's History as a dock panel, tabbed with Layers. Earlier saved versions sit above Open, then this session's steps](./assets/history-panel-for-every-document/burst-dock-panel.png)

## One list, not two

The first version had two sections on a vertical split: Steps above, Saved
versions below.

![The first cut: Steps over Saved versions in two sections, with a JSON diff preview of a Sheet version](./assets/history-panel-for-every-document/first-cut-two-sections.png)

Partway through, the direction came from Eric to make it one integrated list.
That turned out to be the better model. The question it raised was ordering.
Yore autosaves shortly after every edit, so versions saved during the current
session are essentially the steps again. Mixing them in would put a
"Saved 3:14:45" row between every pair of steps.

So the list is chronological and filtered. Saved versions from *before* this
session come first, oldest at the top, each with a save glyph. Then the "Open"
row, or the reason the history was cleared. Then the steps. The timeline
carries a `startedAt`, and a `clear()` moves it forward. Picking a step jumps
to it. Picking a version shows its image or line diff under the list, with
Restore. Arrow keys move through both kinds of row.

## What held up, what didn't

Each of the six apps got the same browser run with real CDP mouse and key
input: labelled edits, jumping back and forward, a new edit from the past
cutting off the dimmed steps, a restore that could itself be undone, and zero
page errors. The float followed its owner through a move and a minimise and
closed with it. That needed one more addition: D2's floats don't move with
their owner by design, but a History panel should. Compared at rest against
the base revision, Text, Brush and Burst were pixel-identical. Page, Sheet and
Slide differed only by the new clock button.

Some things were not verified. I could not get CDP to drive Brush's canvas
resize handle, so the "Resize canvas" reset is covered by unit tests only.
Sheet's version preview is the raw JSON diff that Version History already
showed. Collaboration mode, where history is disabled, was tested through the
widget and not with a live peer.

## Lessons

- **Name steps where the knowledge already lives.** None of the six apps
  needed new state for its labels. The label came from a cell reference, a
  tool, an input type or a property row that was already in hand.
- **A lazily built widget needs its own reactive root.** If a render pass
  calls a factory, that pass owns everything the factory creates. The failure
  is quiet: the widget stays mounted and looks right, and nothing updates it.
- **When one panel breaks and a similar one doesn't, compare them first.**
  Properties surviving the same float ruled out the move and the renderer in
  one step.
- **Leave the trace in the tree.** `yore.history.panelDebug` found the bug on
  its first run.
