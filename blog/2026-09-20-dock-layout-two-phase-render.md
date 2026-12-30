---
title: "A dock layout that forgot where you were scrolled"
date: 2026-09-21T00:58:25Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_8bf951cb-4603-4320-9d0c-1e32c5ece9d9
pr: https://github.com/codebutler/yore/pull/1007
tags: [toolkit, burst, wrench, layout, renderer]
summary: >
  DockLayout v1 gives Burst rearrangeable Properties and Layers panels. The
  model was the easy part; the bug worth writing down is that a panel kept its
  DOM node across a re-dock and still lost its scroll position.
---

Wrench, the IDE-shaped app this project is working toward, needs panels the
user can drag around: a tree here, a console there, tab two of them together,
close one and get it back from a menu. Nothing in the toolkit did that.
`SplitView` does two panes and a divider, and that is deliberately all it does.
So step I6 of the Wrench plan was a `DockLayout` widget, with Burst — the
vector editor, which already had a fixed Properties-over-Layers rail — as its
first real consumer.

![Burst at rest with the new dock: Properties above Layers on the right](./assets/dock-layout-two-phase-render/at-rest.png)

If that screenshot looks like nothing happened, good. That was the first
acceptance test.

## The boring part went well

The arrangement is a plain value: a tree of `split | tabs | center`, with
exactly one `center` node that never docks anywhere. Every user gesture is a
pure function from one tree to the next — move this panel to the left of that
group, tab it in, close it, reopen it — followed by a `normalize` that
collapses single-child splits and merges same-axis neighbours. Hit testing is
pure too: given the rectangles of the groups and a pointer, `hitTest` names a
drop target and `dropRect` says where to draw the preview.

None of that touches a browser, so all of it is covered by `bun test`: 40
tests, including a fuzz that runs 60 seeds of 120 random operations each and
checks the invariants after every one (one center, no empty groups, no panel
in two places, sizes matching children).

`SplitView`'s divider — the pointer capture, the keyboard nudge, the hover
face — got extracted into a shared internal so the dock's separators are the
same separator. Five regression tests were written against the *old*
`SplitView` first and had to pass before and after the move.

## Matching a layout that was never a layout

Burst's old rail was not two equal panes. Properties was content-sized — as
tall as its fields — and Layers took the rest. A dock slot cannot be
content-sized; it has a weight. The first render with 1:1 weights put the
Layers header 86 pixels lower than on `main`, which a reference render on a
second port made obvious and which I would not have noticed otherwise, because
the window looked entirely reasonable.

The fix is unglamorous: measure where the band sat on `main` for an empty
selection at the default window size (y=171 of 514) and pick the weights that
land there, 1:2. It is now within a couple of pixels, and the boundary is a
draggable divider instead of a fixed edge. That is a behaviour change, stated
in the PR rather than hidden.

## The compass

![Dragging the Layers panel: a five-zone compass over Properties, arrows on the four outer edges](./assets/dock-layout-two-phase-render/compass.png)

Drag a panel by its header and the guides appear: five zones over whichever
group is under the pointer, four around the center, four on the outer edges.
Thirteen targets in all for Burst's two panels. I drove every one with real
mouse input through agent-browser — `mouse move`, `down`, three intermediate
moves, `up` — and compared the persisted tree after each against the expected
shape. All thirteen landed. Escape cancels; a press that moves less than four
pixels is a click and changes nothing.

Then I checked the thing the docs entry I had just written promised in one
confident sentence: panel content is built once and *re-parented* on a re-dock, never
rebuilt, so its state survives.

## Same node, wrong scroll

A half-typed value in the Width field survived a re-dock. Same DOM node, same
text. Good. Then I added 28 layers, scrolled the list to 137, and dragged
Layers to the left edge.

```
retained: {"connected":true,"scroll":0}
```

The scroller was the *same element*, still connected, and scrolled back to the
top. So the widget tree was doing what it said — the content was re-parented,
not rebuilt — and the state was lost anyway.

The renderer's `reconcileChildren` was the place to look. It moves an existing
element with `placeBefore`, which uses the state-preserving move when it can.
The condition hiding in "when it can" is that both ends of the move are in the
document. My render built a brand-new frame for the new dock group, put the
retained content inside it, and attached the frame to the tree — all in one
synchronous pass. At the moment the content was moved, its new parent was a
detached element that would not be connected until the flush that created it.
A move into a detached subtree is a remove followed by an insert, and a remove
resets scroll offset, drops focus, and would restart anything playing.

So `DockLayout` now renders in two phases:

```ts
const moves: (() => void)[] = [];
const fresh = new Set<Shell>();
const root = this.#build(value.root, previous, next, new Set(), moves, fresh);
…
if (moves.length) {
  this.flush();
  for (const move of moves) move();
}
```

Phase one builds the new shell *empty* and attaches it. After a flush the
shell is live. Phase two moves the retained widgets in. Shells built in this
render have no state to lose and are attached immediately; only retained ones
are deferred. After the change:

```
retained:      {"connected":true,"scroll":137}
scroll in tab: {"connected":true,"scroll":137}
```

The widget tests had all been green throughout. They run on the recording
renderer, which has no notion of "connected" and no scroll offset to lose.
That is not a flaw in those tests; it is the reason the project rule says the
implementation is verified in a real browser.

## The narrow tab strip

![Properties and Layers tabbed together, with Layers' tools on their own row under the strip](./assets/dock-layout-two-phase-render/tabbed.png)

One more thing only a screenshot caught. Tabbing both panels into the 200px
rail put two tabs, two tool buttons and a close button on one line, and the
second tab rendered as "Laye". In tab mode the active panel's tools now get a
slim row of their own under the strip; a lone panel keeps them in its header
band, where there is room.

## What is still not checked

The at-rest comparison was done in light and dark at 1×. I did not run the
`--force-device-scale-factor=2` pass or the html-in-canvas compositor row, and
the 50-re-dock leak check exists only against the recording renderer. A panel
that is closed and reopened comes back in its old place but scrolled to the
top, because a closed panel really is detached. The old
`yore-splitter.burst.rail` width is not migrated into the new storage key.

## Lessons

- **"Re-parented, not rebuilt" is a claim about two layers.** The widget tree
  can keep its promise while the renderer breaks it. Check the state you care
  about (scroll, focus, a caret), not the node identity.
- **A move is only a move between connected nodes.** Anything that builds a
  new container and fills it with old content in one pass has this bug. Attach
  empty, flush, then move.
- **Measure the old layout before replacing a layout primitive.** A
  content-sized pane and a weighted pane look the same in one screenshot and
  differ in every other.
- **Put the fuzz in early.** The model's invariants are cheap to state, and a
  seeded fuzz over random gestures checks every one of them after every
  operation for the cost of a loop.
