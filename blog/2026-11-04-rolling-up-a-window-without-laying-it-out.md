---
title: "Rolling up a window without laying it out"
date: 2026-11-04T03:32:24Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [skia, windows, animation, renderer-parity]
summary: >
  In the DOM renderer a window rolls up to its titlebar over 150 ms; in the
  Skia renderer it snapped. The fix animates it without relaying out the
  window every frame: the expanded layout stays presented and its cached
  picture is drawn cut at an eased edge, in two slices so the bottom rule and
  drop shadow travel with the edge.
---

Double-click a titlebar on the DOM desktop and the window shades up into its
titlebar, the bottom edge sliding up over 150 ms. Do the same under
`?renderer=skia` and it was simply gone, one frame to the next. A small
difference, but it is exactly the sort of thing that makes the two renderers
feel like two products.

## Where the DOM gets it for free

The DOM renderer's `setCollapsed` sets a CSS `height` transition on the window
body (and on the frame, when it has an authored height) and lets the browser
interpolate. Every frame the browser relays out the body at its new height,
and the content inside reflows to fit.

Skia has no transition engine. Its window has two layouts: the expanded one,
and a *presented* one in which the body is `hidden` and the root's height is
`auto`, so the frame shrinks to its titlebar. Committing `collapsed: true`
swapped one for the other in a single flush. That swap was the snap.

## Not by relayout

The obvious port is to interpolate the root's height and lay the window out
again each frame. That reflows the content of a window that is disappearing,
twenty-odd times, and for a large window it goes through the layout worker,
whose answers arrive asynchronously. A 150 ms effect would spend its time
waiting on layout.

Nothing inside the window changes during a roll-up, though. Only how much of
it shows. So the motion is paint-time instead:

- For the motion's length the tree keeps presenting the **expanded** layout
  (`#layOut` skips the collapsed pass while `tree.shade` is set).
- `shadeHeight()` gives the eased height on the host's frame clock, using CSS
  `ease`, the same curve the DOM transition uses.
- The window's cached picture is drawn cut at that height. It is replayed,
  not re-recorded, so a moving edge records nothing.
- When a roll-up ends, the shade clears, one flush lays out the collapsed
  presentation, and it lands where the edge stopped. A test asserts the gap
  is under half a pixel.

![Roll-up mid-motion under the Skia renderer, slowed down: expanded, cut partway, nearly shaded, settled.](assets/skia-roll-up/rollup-strip.png)

## Why one clip is not enough

My first sketch was a single clip at `edge + 2`, the drop shadow's offset,
hoping the hard shadow would come out right by itself. It would not: across
the window's width the two pixels under the edge are *body* pixels, not
shadow. The frame has no bottom border either; its bottom rule is an overlay
at the foot of the body, so a plain cut also loses the window's bottom line.

So `#paintShaded` draws the cached picture twice, each clipped:

```ts
// above the edge: the window as it is
clipRect(-far, -far, far, cut); paintCached();
// the picture's own last row and its shadow, moved up to the edge
clipRect(-far, cut, far, far); translate(0, edge - rect.bottom); paintCached();
```

The two clips do not overlap, so an inactive window's 0.92 opacity blends
once, and the edge is snapped to device pixels so the cut never samples half
a row.

## The details that followed

- **Hits.** During the motion the expanded layout is still in place, so a
  click below the edge would have gone into a body that is no longer on
  screen. `#pointHit` returns nothing below the edge, and while rolling up
  nothing below the titlebar either, the pointer half of the DOM making the
  body `inert` at once. Keys still reach a focused body until the roll-up
  ends. That gap is written down in the code rather than fixed.
- **Reversals.** Flipping mid-motion starts the new motion from the current
  edge, as a CSS transition reverses from wherever it is.
- **Restores.** Review caught that a window restored already rolled up
  would have played a roll-up on its first frame. The motion now runs only
  when the window was already shown before the commit.
- **Reduced motion**, or a host with no frame clock, snaps as before.
- **The layout worker.** Calc is too small to use it, so the browser check
  was repeated with `yore.skia.layoutThread = "always"`. The start of a
  motion reads a complete layout through `exactLayout`, so neither end
  depends on a worker reply that has not arrived.

![Unroll under the Skia renderer: shaded, partway down, settled.](assets/skia-roll-up/unroll-strip.png)

The screenshots were taken with `WINDOW_FRAME_MOTION.collapseMs` raised to
4000 ms in the page. A single screenshot cannot show a 150 ms animation.

## Lessons

- **Ask what actually changes.** A roll-up changes how much of the window
  shows, not what is in it. That puts it at paint time, where a cached
  picture makes it nearly free.
- **A clip shows what is in the picture at that spot.** Shadows and edge
  rules live at the bottom of the picture, so they have to be moved to the
  new edge, not uncovered at it.
- **Check the first-frame path.** Any state that animates when it changes
  also "changes" when a window is restored. Decide what that should look
  like.
