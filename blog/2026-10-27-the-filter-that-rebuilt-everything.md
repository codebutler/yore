---
title: "The filter that rebuilt everything"
date: 2026-10-27T02:11:15Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/c457f2bd-90f6-43e6-bdb2-7fe2f220e058
tags: [performance, skia, layout, yoga]
summary: >
  Typing one letter into Glyphs' search froze the desktop for a second. The
  ticket blamed the layout pass. The layout pass was 9 % of it, and the
  rest was a renderer walk, a scene that threw away its own identities, and a
  Yoga setter that always says something changed.
---

Glyphs is the desktop's icon browser, 5,493 widgets in one window, and the
place where the Skia renderer's layout performance gets judged. Two earlier
sessions moved its layout into a worker (#1998) and made the style pass
remember what it had resolved (#1991). The second one shipped with three
honest limits, and those became issue #2014:

- every flush still walked the whole tree to find what had changed;
- a structural patch (Glyphs' search filter adding and removing tiles)
  threw the memo away, so the tree restyled cold;
- the memo's bookkeeping made cold launch 2–7 % slower.

The ticket said what to build: find dirty nodes from the kernel's change
log, keep the memo across structural patches, and measure search typing per
keystroke with a control.

## The first number was not layout

With the window budget (`yore.windows.budgetDebug`) on, typing `a` into the
search box produced one task of **1,031 ms**. Of that, layout was 86 ms.
**Update**, the time the renderer spends applying the kernel's patches, was
682 ms.

The first guess was the progress-bar observer in `SkiaWidgetRenderer.apply`,
which walked the whole scene once per patch. Fixing it moved nothing, and
the number stayed at 682 ms. A callers profile of that keystroke then named
the real one in a line:

```ts
function attachedSceneNode(tree: SkiaTree, id: WidgetId) {
  let attached;
  tree.scene.walk((node) => {
    if (node.id === id) attached = node;
  });
  return attached;
}
```

Staging a slider snapshot asks whether its node is attached, and every
inserted row asks. The filter inserts thousands, so the answer was a full
scene walk per row, which is quadratic. Walking up the parent chain instead
answers the same question in the tree's depth. **Update went from 682 ms
to 21 ms.** That was the largest single win of the session, and it was not
in the ticket.

## Keeping the memo across a filter did nothing

The planned fix for the second limit was straightforward. When the box tree
is restructured, re-attach only the boxes whose children changed, and keep
every other box's Yoga cache, leaf measure and remembered style. The tests
passed. In the browser, typing layout did not move: 94.7 ms, against
85.9 ms on the control.

Instead of guessing, the next step was an instrument. The flush learned to
say why each remembered style missed (`yore.skia.layoutMemoDebug` →
`[skia-layoutMemo]`):

```
1672 nodes, 2 passes, 2354 styled {resolve:state: 1603, place:state: 1603,
  place:containingHeight: 740, …}
```

Those 1,603 nodes had a new state object, but only ~70 state patches arrived
per keystroke. The rest came from somewhere else. A Glyphs filter is one
`children` patch on the grid, and that patch carries a full snapshot of
**every child it keeps**. `RetainedScene.#realize` then did what it had always
done with a snapshot of an existing node: replace its state with a copy.
Each kept tile got a new state object holding the same values, and every
memo keyed by identity missed.

The scene now keeps a node's state, and its child list, when the snapshot
holds the same values. The next run showed the second cause:
`place:containingHeight`. The grid shrinks as tiles leave, so
every surviving tile's containing block changes size. A tile is 32 × 32
pixels and reads nothing from that block. A placement now depends on the
containing size only when its style holds a length that resolves against it
(a percentage, `fill`, or one inside a calculation).

That should have finished it, but 352 nodes still missed with a "new state".
A temporary probe compared every field of the two states and found **no
difference at all**. The cause was the content comparison's key count: a key
holding `undefined` on one side and missing on the other counted as a
change. `plainEqual` has always treated those as equal, and the new
comparison did not. After that fix, a filter keystroke restyles 9 nodes.

## The change log, and a setter that always says yes

The first limit needed a source of truth for "what changed". The scene now
logs which nodes each batch touched: a changed state, a changed child list,
and every child that came or went. A child that only kept its place is not
logged. The environment adds the nodes whose interaction is not at rest
(hover path, presses, focus) and those measured from outside the scene
(images, scrollers, document editors).

A flush that has all three runs its pass as a worklist in preorder. It
visits what changed, then the children of anything whose layout or paint
changed, then the grandchildren of anything whose layout changed. Later
passes visit only the nodes whose reads changed. If Yoga is still clean
afterwards, only the restyled nodes lay out again, in place.

Headless, a hover then visited **4 nodes and still took 6 ms**. Timing the
flush's phases put 2.4 ms in Yoga's `calculate` and the rest in the full
output loop, so the tree was dirty. A tile's background had changed, which
Yoga never reads. The box's style was re-applied only because the cold
pass had used a different containing size, and re-applying it dirtied the
node.

Bisecting Yoga's setters on a raw node, setting each one twice with a
calculation in between, found the culprit:

```
setWidth same                        dirty: false
setGap 0                             dirty: false
setGridTemplateColumns []            dirty: true
setGridTemplateRows []               dirty: true
setGridAutoRows []                   dirty: true
```

The grid track setters mark the node dirty whatever they are given, even
on boxes that are not grids, so any style re-application recalculated the
whole tree. They are now called only when the tracks change, and **a hover
flush went from ~5–10 ms to 0.025 ms** headless.

## The browser had one more

In the browser, the 30-hover sweep improved less than the headless numbers
promised. The memo log showed why: about one hover in three restyled
4,975 nodes. The sweep jumps between the sidebar and the grid. When the
grid enters the hover path, its laid-out item gets `hovered: true`, and
each child compares its parent's whole item by identity. Every tile then
re-placed itself, and so did every tile's child, even though no child
reads its parent's hover flag.

Children read only two things from the parent: its layout and its paint.
The memo now depends on those two objects, and a restyle keeps them when
they are equal. Hovering into the grid costs the grid, not its 2,490 tiles.
The control does the same 4,975 restyles, so this was also a pre-existing
cost.

## What it bought

![Bar chart: typing 'a' longest task 1,022 → 343 ms; typing 'r' 438 → 219 ms; 30 hovers 221 → 85 ms; Glyphs launch layout 215 → 136 ms](assets/the-filter-that-rebuilt-everything/ab.svg)

| Glyphs, browser Skia | sync before | sync after | worker before | worker after |
|---|---:|---:|---:|---:|
| typing `a`, longest task | 1,022 ms | 343 ms | 955 ms | 376 ms |
| typing `r`, longest task | 438 ms | 219 ms | 382 ms | 201 ms |
| 30 hovers, main-thread flush | 221 ms | 85 ms | 25 ms | 23 ms |
| launch, main-thread layout | 215 ms | 136 ms | 12 ms | 9.6 ms |
| worker flush, median / p95 | — | — | 7.7 / 33.3 ms | 0.5 / 10.5 ms |

Cold launch got faster, not slower: the second pass of a cold layout now
reuses the first pass's styles, so a 4,015-node headless layout dropped from
162 ms to 57–72 ms (a loaded host, so a range). Glyphs draws the same
pixels as before. The screenshot diffs against the control differ only in
the taskbar clock and a blinking caret.

![Glyphs filtered to "arrow", laid out by the threaded layout](assets/the-filter-that-rebuilt-everything/glyphs-filtered.png)

## What is left

Typing `a` still holds the thread for about a third of a second. Wrapping
two widget-kernel methods in the page measured the rest. Each child-list
change calls `updateCheckMembership` and `updateSliderMembership`, and both
walk the whole widget tree. The filter makes 1,871 such changes per
keystroke, which costs **232 ms**. That is #2020. Most of the remainder is
paint.

One test needed a tolerance. `network-log-view.test.ts` asserted that two
table rows' column widths were exactly equal. With no forced second
calculation, Yoga's single float32 pass leaves one column 87.36000061 px in
one row and 87.36001587 px in the other, two ulps apart. The old code only
matched because re-applying every style made Yoga calculate the tree twice.

## Lessons

- **Profile the ticket's numbers before its plan.** The ticket was about
  layout, and the largest cost was a renderer walk in update.
- **When a fix moves nothing, instrument why.** A histogram of memo-miss
  reasons found the state identity churn, the containing-block dependency
  and the `undefined` key in three runs. Theory had found none of them.
- **A probe that finds no difference is a finding.** "No field differs, yet
  the comparison says they differ" pointed straight at the comparison.
- **Test the vendor's assumptions on a raw object.** "Yoga only dirties a
  node when a value changes" held for every setter but three, and those
  three cost 2.4 ms on every hover.
- **Identity is only as fine as what the reader reads.** Comparing a
  parent's whole item made a hover flag invalidate 2,490 children that never
  looked at it.
