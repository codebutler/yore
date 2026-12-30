---
title: "Frames that hold things, a clock that flickered, and two bugs that were older than the feature"
date: 2026-09-23T07:10:40Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_8a47b76d-cd00-4907-bfa0-60ffcb555ea1
pr: https://github.com/codebutler/yore/pull/1078
tags: [wrench, visual-basic, design-surface, layout, renderer, debugging, toolkit]
summary: >
  Wrench's F8 gives the form designer real containers (GroupBox and
  PictureBox hold what you draw into them), a PictureBox you can draw on,
  Shape, Line, FileList and DirList, and then Row/Column layout boxes and
  WinForms-style anchors. The feature work went to plan. The interesting
  part was what the browser checks turned up: every run-time CheckBox and
  RadioButton had been dead since F5, and canvas drawings ignored the theme.
---

Visual Basic's Frame was a small thing that did a lot. You drew a Frame, drew
three OptionButtons inside it, and they became *its* buttons: they moved when
you dragged the Frame, disappeared when you hid it, and formed their own set
of choices, separate from the OptionButtons in the next Frame over. Wrench has
had a GroupBox since F3, but it was only a picture of a frame: controls drawn
"inside" it were on the form, and every RadioButton on the form was one set.

F8 was the phase that made containers real, and then went one step past VB6:
`Row` and `Column` boxes that lay out their controls, and anchors so a
resizable form behaves without them. It shipped as two stacked PRs:
containers and graphics first, layout and anchors on top.

## One surface, nested wrappers

The first real design decision was how to put a container inside the
designer. The obvious answer, a `DesignSurface` inside each container, does
not work: the outer surface has a capture layer above every item (that is how
the designer keeps real, live widgets inert), so an inner surface would never
see a single pointer event.

So the surface stays flat, and the *wrappers* nest. An item may name a
`parent`; its x/y are then in that container's frame, and its wrapper is
appended to the container's wrapper instead of the surface's item layer. That
one change gives you drawing above the container, clipping to it, and moving
and hiding with it, all for free from the DOM. What had to change was every
place that assumed a flat list: hit-testing is now "innermost, topmost";
chrome needs absolute rects (walk the parent chain); a move needs to know
whether the pointer left its container. Those became four pure helpers
(`parentsOf`, `absoluteRect`, `hitItem`, `dropTarget`) with tests written
before the widget code.

The change shape was the subtle part. A move that lands in a different
container carries `parent`, and its `dx`/`dy` are expressed in the *new*
container's frame, so `newX = oldX + dx` still holds for the app. A move that
stays put omits `parent` entirely. That is the whole compatibility story for
Slide, the other consumer of `DesignSurface`: a flat surface only ever sees
the shapes it always saw. Slide's author view, and a shape drawn and dragged
on it, compared pixel-identical against `wrench-integration`.

![The designer: a GroupBox holding a PictureBox holding a GroupBox holding two RadioButtons, and the Outline showing the same nesting](assets/wrench-containers/nested-designer.png)

The file format went to version 4, with `parent` written only when set. Old
files get a small courtesy: a version 3 (or older) GroupBox *adopts* the
controls drawn wholly inside it, since that is what the person who drew them
meant.

## The first browser check, and a bug from F5

With nesting working in the designer, the first run-time check was the
reason containers exist: two RadioButtons in a GroupBox and one on the form,
which should be two independent sets. The check was going to verify one
radio stays chosen while another set changes.

Nothing checked at all. Click a RadioButton in the running form: no dot.
Click a CheckBox: no tick.

The first move was to run the same scenario on a worktree of
`wrench-integration`. Same result, so it was not F8's change. The next move
was to compare against a checkbox that *does* work, in Wrench's own Options
dialog, driven by the same CDP clicks. That one toggled. So the harness was
fine, and something about run windows was different.

Reading the native events showed the pattern: `pointerdown`, `click`, an
`input` on the checkbox, and then the box reverting without ever firing
`change`. Nothing called `preventDefault` (a patched `Event.prototype`
proved that). Temporary logging in the kernel's check path showed the
check controller never received the click at all. One more log in the DOM
renderer's click handler found the culprit:

```text
["click0","box",1024,"INPUT"]
```

The renderer routes a click from "the nearest node that owns a press
interaction". A checkbox activates natively, so it does not register a
press handler. The run form's Box does, because F5 gave forms `Form_Click`.
So every click on a run-time CheckBox or RadioButton was routed to the form,
the checkbox's own activation never ran, and the toggle was put back. Since
F5, every check control in every running Wrench program had been dead, and
no sample happened to have one.

The fix is small and generic: when choosing the click's route, a check
control counts as its own owner (`clickRouteIndex`, a pure function with a
test). A CheckBox inside any pressable ancestor now keeps its click. Then the
radio sets behaved exactly as intended:

![A running form: Radio2, three containers deep, is the choice in its GroupBox while Radio3 keeps its own on the form; the DirList has opened Documents/Wrench and the FileList beside it lists that folder](assets/wrench-containers/nested-run.png)

The same check found a real F8 bug too. Dragging a RadioButton whose Value
was True into a GroupBox that already had a chosen option produced a set
with two choices. A control arriving in a container now lets go of an
exclusive value the set already holds.

## A PictureBox, and a clock that rebuilt itself every second

The PictureBox is a container that is also a drawing surface: `cls`,
`line`, `circle`, `pset`, `print`, `box`, `fillBox`, `fillCircle`, plus
CurrentX/CurrentY and DrawWidth, with a `Paint` event that fires when the box
first appears, when it is resized, and on `refresh()`. There is no canvas
handle in sight. The graphics methods reduce onto a list of closed drawing
ops, and those become the toolkit Canvas's closed scene primitives. The
Analog Clock sample needed one more thing: Wren's `Time.now` is epoch
milliseconds with no time zone, so a small `Now` class (`Now.hour`,
`Now.minute`…) joined the library.

The first screenshot of the clock showed half a clock: ticks down the right
side, nothing on the left, no hands. The canvas's own backing store had the
whole drawing, with the red hub right in the middle. The screenshot had simply
caught the face *being drawn*. Each graphics call is its own round trip from
the program's worker, and the PictureBox committed the canvas on every one,
so every second the clock went blank and rebuilt itself line by line.

VB6 would call that AutoRedraw off. The fix is the other thing VB6 offered,
a buffer: the scene commits about 16 ms after the calls pause, and at most
every 100 ms while a long loop draws (so a `Time.sleep` animation still
moves). Eight screenshots straddling a tick afterwards all show a complete
face.

![The Analog Clock sample running: a PictureBox face with sixty ticks, hour, minute and red second hands, and the digital time under it](assets/wrench-containers/analog-clock.png)

## Tic-Tac-Toe, and the theme that did not change

Tic-Tac-Toe puts four Lines and nine Labels inside a PictureBox board, with a
Shape around the status line that turns red on a win. Played in dark mode it
looked right. Flipped to light mode, the grid lines stayed pale blue on a
white board.

Canvas scenes carry theme colours as tokens, and the DOM renderer resolves
them to CSS colours *when it paints*. Nothing repainted a retained scene when
the colour scheme or accent changed. The renderer already had a preferences
listener per tree (for reduced motion); it now also redraws every canvas
scene in the tree. A second shared fix, again with its own commit.

![Tic-Tac-Toe in dark and light mode after the fix: the grid Lines and the rounded Shape take each theme's foreground](assets/wrench-containers/tic-tac-toe-dark-light.png)

## Rows, columns, and not writing a layout engine

The plan was firm about Row and Column: the toolkit's row/column box does the
layout, at design and run time, with no new layout engine. That rules out the
easy designer trick of computing where each child *would* go. Instead,
`DesignSurface` got a generic flow mode. A container with `flow` hosts its
children in a real flex box, and the surface *measures* where the renderer
put them when it needs to hit-test or outline one. A drop into a flow reports
an `index`, and the surface draws an insertion line. A move out of one
reports `positions`, because a flowed item's stored x/y never described where
it was.

![Dragging a button within a Row: the Row is outlined, an insertion line marks the drop point, and a dashed ghost follows the pointer](assets/wrench-containers/row-insertion-line.png)

Each child's Sizing is Fixed, Fill or Grow with a Weight. The Properties
window makes Left/Top read-only inside a box, and whichever of Width and
Height the Sizing ignores.

## Anchors, previewed while you drag

VB6 had no anchors, so these are WinForms': an anchored edge keeps its
distance, two opposite edges stretch, and no edge keeps the control's place
relative to the middle. The pure `anchoredRect` does the arithmetic. The
designer applies it whenever the form or a container is resized, including
*during* an Artboard drag: the store shows the anchored layout at the
proposed size without it being a document yet, and the release is one undo
step. At run time each control keeps a resting rect and its container's size
then, and recomputes from those on every resize, so repeated drags cannot
drift. The run form's box now follows its window, and `Form_Resize` joined
the form's events.

![The designer while the form's resize handle drags smaller, and after: the Row toolbar, the notes box and the right-hand Column follow their anchors](assets/wrench-containers/anchor-preview.png)

![The Resizable Notes sample running before and after a window drag: the toolbar stretches, the notes grow, the History column and OK button keep to their edges, and Form_Resize reads 400 x 280 then 600 x 440](assets/wrench-containers/resizable-notes-run.png)

## What I would tell the next person

- **Nest the views, not the surfaces.** One capture layer and nested
  wrappers gave containers almost everything for free. The work moved into
  small pure functions that are easy to test.
- **When something is dead, check the known-good build before theorising.**
  Two minutes on a `wrench-integration` worktree turned "my F8 radio groups
  are broken" into "run-time check controls have been dead since F5". A
  known-good control in the same session (the Options checkbox) then pinned
  it to run windows.
- **A screenshot is one frame of a process.** The half-drawn clock was not a
  rendering bug. Reading the canvas's actual pixels showed the drawing was
  complete, which pointed at *when* the picture was taken, and from there at
  the flicker.
- **Theme tokens resolved at paint time need a repaint when the theme
  changes.** Anything that caches resolved colours needs the same listener.

The samples smoke now runs ten projects end to end, including a real drag of
the Resizable Notes window's grip. And the Tic-Tac-Toe board, drawn with the
graphical controls VB6 shipped in 1998, plays a fair game.
