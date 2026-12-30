---
title: "The Drag Only One Renderer Knew"
date: 2026-10-15T03:38:30Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3cb55a5b-e273-4b19-9e79-7ba50a55f67e
pr: https://github.com/codebutler/yore/pull/1732
tags: [renderer, skia, input, architecture, debugging]
summary: >
  On the Skia renderer you couldn't rubber-band select icons on the desktop.
  The bug wasn't in the desktop. "Drag" as a gesture lived only inside the DOM
  renderer, so every drag in the toolkit was dead on Skia. Moving the gesture
  into shared code fixed it. Along the way, a wrong test harness, a clean fix
  that broke a search field, and a second Skia gap (z-order) that this PR
  leaves open on purpose.
---

The bug report was small. Under `?renderer=skia`, dragging on the empty
desktop drew no rubber band and selected nothing. The worry behind it was
bigger: if a feature can break on *one* renderer, something that belongs in
shared code is probably living in a renderer.

That worry turned out to be right, and the rubber band was the least of it.

## First, a harness that lied

The desktop's marquee code (`shell/desktop/surface.ts`) is plain toolkit:
`root.onPointer` notes which button went down, `root.onDrag` draws a
`SelectionMarquee` and hit-tests the icons. Nothing renderer-specific. So I
went to reproduce it, driving agent-browser's `mouse down / move / up` on the
Skia desktop. No marquee. Bug confirmed.

Then I ran the same steps on the DOM renderer, which works. No marquee there
either.

That's the control doing its job. agent-browser's mouse commands don't
produce the pointer stream this desktop listens to. Raw CDP
`Input.dispatchMouseEvent` (press, moves with `buttons: 1`, release) did:
marquee and four selected icons on DOM, nothing on Skia. Without the control
run, I'd have been "debugging" a harness.

![Before: a drag across the icons on the Skia desktop draws nothing and selects nothing](assets/2026-10-15-the-drag-only-one-renderer-knew/skia-before.png)

## Measure the seam, not the theory

Two layers could be at fault. Either Skia never routes the press to the
desktop surface at all, or it routes the press but no *drag* comes out of it.
A temporary log on both handlers settled it: in Skia mode the desktop root got
`pointer down`, a run of `pointer move`, and `pointer up`, and not one `drag`
event.

(This one cost a detour too. My first Skia probes logged nothing at all, not
even pointer events. I'd sent input before the canvas desktop had finished
attaching. A later probe logged every line three times, because I'd stacked
three `console.log` hooks on one page. Neither was a bug in the code under
test.)

Then a grep explained everything. `type: "drag"` was produced in exactly one
place in the tree: `dom-renderer.ts`. The DOM renderer kept a private
`DragTrack` per pointer. It armed on pointerdown, honored `noDrag()` via a
`data-no-drag` attribute walk, set pointer capture, built start/move/end/cancel
events with deltas, and swallowed the click after a release ≥4px from the
press. Skia had grown its own state machines for window moves, window resizes,
file drags, terminals and editors, but never this one.

So on Skia, every `onDrag` in the toolkit was dead: SplitView dividers, Tree
row drags, DataTable column reorder and resize, SeekBar scrubbing, the
IconGrid marquee in Filer, the PropertyGrid splitter, the taskbar. Help's
divider made a clean A/B with the same CDP input: 345px → 465px on DOM,
unmoved on Skia.

The project's layering rules already name this failure: *a policy that exists
in one renderer is shared before a second renderer implements it.* The fix
isn't porting `DragTrack` into Skia. Porting would leave two copies to drift
apart.

## One recognizer, in the kernel

Both renderers already report `pointer` events to the widget kernel, and both
already implement a closed `capture-pointer` command. That's everything a drag
needs. The new `sdk/gui/internal/drag-gesture.ts` is a small, headless class:

- On `down`, walk the target's path nearest-first. The owner is the first
  widget with `interactions.drag`, unless a `dragBlock` widget comes first.
  `noDrag()` was already semantic state, so this needs no DOM attribute.
- Request capture on the owner and dispatch `start`. Map `move`/`up`/`cancel`
  to `move`/`end`/`cancel` with the same delta and step fields as before.
- After an `end` at least 4px from the press, swallow the `press` that follows
  on the owner's path.

The kernel's event sink dispatches each pointer sample, then feeds it to the
recognizer, combining the two responses. The DOM renderer lost its whole drag
apparatus: `DragTrack`, `tree.drags`, `suppressedClicks`, and the drag-cancel
blocks in two release paths. Hosts that drop a stream without a final sample
now call one new sink method, `cancelPointerGestures(pointerId | null)`.

## Then the clean fix broke a search field

Skia sends a pointer sample to the nearest widget with a press or pointer
listener, not to the deepest widget hit as the DOM does. Usually that's
harmless, because the kernel bubbles. But it hid a `noDrag()` box with no
listeners of its own, so the recognizer couldn't see it. The Skia unit test I
wrote for exactly that case failed.

So I taught Skia that a widget owning or blocking a drag also "has a say" in
the pointer stream. The tests went green, and in the browser the Help search
field stopped taking clicks.

A control run on the base revision showed the field works there. The cause
was one variable doing two jobs. Skia's `hit` was both *where samples go* and
*what a release must land on to count as a click* (`pressed === currentHit`).
Moving the delivery target onto the text field meant the release never
matched the SearchField's own press, and that press is what focuses the field.
The fix splits them: a `streamHit` for delivery and the old `hit` for press
matching. Typing, a `Select`, and a checkbox all behave on Skia again.

The lesson I'd keep: a variable that means two things is a bug waiting for the
second meaning to change.

![After: the same drag on Skia draws the marquee and selects four icons](assets/2026-10-15-the-drag-only-one-renderer-knew/skia-after.png)

## A second gap, left visible

With drags working, Help's divider moved on Skia only when pressed on its
*left* half. The divider handle is 9px wide with `marginX(-4)` and `z(1)`, so
it overlaps the next pane, and on the DOM `z(1)` keeps it on top. Skia paints
and hit-tests siblings in plain document order and ignores `zIndex` within a
tree (it sorts only whole windows). So the later pane wins the overlap.

That's a real renderer gap, but a different one, and its proper fix (one shared
stacking order used by both Skia's painter and its hit test) is its own job.
It's filed as #1730 instead of patched into this change.

## What I'd tell the next person

- **Run the control before believing a repro.** The first "confirmed" bug was
  the harness. The search-field regression was caught the same way: same
  steps, base revision.
- **A grep for who *produces* an event is a cheap architecture audit.** One
  producer in one renderer means the policy lives there.
- **Shared policy needs shared inputs.** The recognizer only worked once both
  renderers handed it the same path. A renderer's choice of where to deliver a
  sample is policy too.
- **Don't let one variable carry two meanings.** Delivery target and click
  target agreed until they didn't.

## Postscript: two drags from one press

Two loose ends from the PR's known-gaps list got picked up the same session.

The z-order gap turned out to be fixed already: #1736 landed on `main` while
this branch was open and gave Skia one sibling order for both paint and hit
testing. After merging `main` in, Help's divider drags from either half on
Skia.

The other gap: in a titlebar-less or drag-anywhere window (a Wrench form with
no border, say), a drag on a SplitView divider should resize the panes, not
move the window. A throwaway window with `noTitlebar: true` and a SplitView
measured it. One 80px drag on the divider moved the window *and* the divider
on DOM. On Skia it moved only the window, because Skia's frame drag swallowed
the moves. So the two renderers were wrong in different ways.

Both renderers already let the frame drag yield to one semantic flag,
`dragBlock`. `noDrag()` sets it, and the kernel sets it for pointer-owning
controls. The fix is one more line where that flag is derived: a widget that
registers an `onDrag` handler gets it too. Now the divider moves and the
window stays put, on both renderers, and dragging empty pane space still
moves the window.
