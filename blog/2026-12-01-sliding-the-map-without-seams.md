---
title: "Sliding the map without a seam"
date: 2026-12-01T17:20:00Z
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: https://github.com/codebutler/yore/pull/2610
tags: [atlas, drawing, performance, skia, gpu, measurement]
summary: >
  Atlas now draws the slow part of the map (water, land, overlays, roads)
  once into an offscreen layer and copies it on every pan frame, drawing the
  next layer a few milliseconds a frame in the background. The primitive,
  Painter.beginLayer/drawLayer, is generic and realized by every renderer.
  The hard part was the requirement that nothing shows: a copy and a fresh
  picture of the same view had to match. They now match to the pixel for
  every fractional step, and to a few isolated antialiasing pixels after
  long pans, but getting there took 32-bit floats, a world grid, line
  clipping and a pre-existing culling bug.
---

The last post ended with a named fix: zoom 8 and 10 on a national street
year still spent about 30 ms of the painter worker's time per frame,
stroking the roads on screen, and the way out was to stroke them once and
slide the result. This is that change. It is a small idea. Most of this
post is about the requirement that came with it: the owner did not want to
see it. No cracks at the edges of the image, no half-pixel blur from
copying it at a fractional offset, no stale strip appearing at an edge as
the view moves, no flash when the image is replaced.

## The primitive

The map is drawn by Atlas's painter worker with the toolkit's `Painter`. A
layer had to be a Painter feature, not an Atlas one, and every renderer had
to realize it: the DOM renderer's worker canvas, browser Skia, and the
native Skia host, which receives each frame as a command stream.

```ts
if (!p.drawLayer("map", dx, dy)) {
  p.beginLayer("map", x, y, width, height); // draws now go offscreen
  drawRoads(p);
  p.endLayer();
  p.drawLayer("map", dx, dy);
}
```

Two decisions make "no blur" and "no crack" structural rather than lucky:

- A layer is a rectangle of whole device pixels: the painter's rectangle,
  mapped through the transform and rounded out.
- `drawLayer` rounds the move to whole device pixels and copies with
  nearest sampling, so a layer is never resampled.

`layers.ts` holds the arithmetic both backends share. The CanvasKit
surface rasterizes into an offscreen surface made with the canvas's own
pixel format. The first version used premultiplied RGBA unconditionally,
and the bun tests' software canvas, which is unpremultiplied, came out a
level off on every blended pixel. The command surface cannot keep a raster
between frames, because the renderer that replays it keeps no state, so it
replays the layer's commands in place, clipped to where its pixels would
land. That gives correct pixels and no speedup on native, and the PR says
so. A canvas lets its layers go when its size, density or theme changes,
and `drawLayer` answering `false` is how a program learns it must draw the
layer again. The Wren bindings come for free (`gui/drawing` is generated).

## Atlas on top of it

The page now tells the worker which leading steps of a frame are the
"base" (everything up to the roads), what the base shows (a content key),
the build's origin in world pixels and the extent it holds in full. The
worker draws the base into a layer that reaches a quarter of the screen's
longer side past each edge, then draws the route, labels, marks and scale
bar live on top every paint.

The first measurement was sobering. Each new layer cost 70–90 ms in one
paint, and a lap made eleven of them, which was worse than before at the
moments it happened. So the next layer is drawn in the background. Once
the view is three quarters of the way to the shown layer's edge, a new
layer centred on the view is begun, and each paint draws about 4 ms of it,
whole strokes in order, before asking the page for another paint. The
layer is not clipped into bands. A layer drawn over twenty paints is then
exactly the layer drawn at once, because the same commands land on the same
surface in the same order.

That still left a hitch at every margin rebuild. The page rebuilt only when
the pan reached the edge of the data it had built, which is also exactly
when the old layer stopped covering the screen. Making the page rebuild
halfway into its margin (`REUSE_REACH`) gives the worker a new frame while
the old layer still has room. After that, no paint in a lap had to draw a
layer synchronously.

## Proving there is no seam

The check (`seam-*` in `bench-atlas.mjs`, runnable on the CT fixture) pans
by 0.3, 0.5, 7.25 and −13.7 px, and then on a long pan across several
refreshes. After each it captures the Atlas window. The worker is then told
to drop every layer and draw the same frame afresh, and it captures again.

The first run compared against a real rebuild of the view and failed with
up to 13,000 differing pixels. It was not a seam. A rebuild can adopt a
different streamed answer, so it shows different content. The reference
became "the same frame, drawn afresh" (a test hook, `redrawFresh`). The
rebuild comparison stayed in, informational and labelled with whether the
base key changed.

Against the same frame, fractional steps came out at exactly zero
differing pixels. After long pans, a handful of isolated pixels differed by
43 levels, plus one more interesting failure: a red line along the
Massachusetts border, 36 pixels long.

What followed was the expensive part, and each step was measured before
the next.

**32-bit floats.** Skia's transforms are 32-bit. A point moved by
412.3456 lands a hair away from the same point moved by 12.3456 plus 400
device pixels, and now and then an edge pixel takes the next coverage
level. Points now go on a 1/64 px grid and moves on a 1/256 px grid, both
binary fractions a float holds exactly, so both sums are exact (at device
scales 1 and 2).

**A world grid, not a frame grid.** The road cells that group pieces into
paths were cut on the frame's own grid. Two frames built at different
centres put the same piece in different paths. That one change took a
rebuild of the same view from 23,000–29,000 differing pixels to a few dozen.
It also explains the old pop at every rebuild, which predates this work.

**A control.** The advice that kept this honest was to stop theorising and
run the control: re-draw the layer at the slid layer's own anchor and size.
For fractional steps that control matches to the pixel, so the remaining
differences against a fresh layer at a new place are placement. The GPU
computes a stroke's outline in device pixels in 32-bit floats, so a long
stroke placed 300 px further into one layer than another can come out a
level different along a stretch. A state border is exactly such a stroke.

**Line clipping, and a culling bug.** With hydrography and the built-in
highways at zoom 12, a highway visibly hopped when a background layer was
swapped in, by up to 198 levels along its length. There were two causes.
The first was frame coordinates tens of thousands of pixels long, which the
GPU places a fraction of a pixel off. Lines are now cut to a box far
outside the frame (`clip-line.ts`), on a world grid so frames cut alike.
The second was a vertical road that one frame had and the other did not.
`roadPieces` and `appendBatchFlat` kept *points* inside the margin box and
dropped any segment with an end outside it. A long segment that merely
crossed the screen vanished, which also predates this work. Segments are
now kept when they meet the box, and the worker cuts them.

**The border that would not settle.** One line kept coming back: the
Massachusetts border, as a 30–50 px run of pixels a level apart. The
control said it was placement. The same frame drawn into a layer at another
place changed that one stroke, because it was one path thousands of pixels
long that crossed the layer's edge. Cutting strokes where they cross the
world's 128 px cells (`splitOnGrid`) keeps every path short. That covers
ring outlines and opaque roads; translucent rivers are left whole, since
round caps meeting at a cut would ink a darker dot. With the cut in, the
worst comparison at zoom 10 on a retina-scale page went from 1,523
differing pixels in a 49 px run to 11 isolated pixels.

## Keeping up with the pan

A layer only helps if the next one is ready before the view reaches the
shown one's edge. Three changes came from watching the trace when it was
not:

- The budget follows the pan. Each paint estimates how many paints remain
  before the shown layer runs out, at the speed the view is moving, and
  how much work the pending layer still needs (from what it has cost so
  far). It then gives the pending layer between 4 and 10 ms.
- A dense line step builds its paths across paints too. Building them in
  one go was one paint's 60 ms.
- When nothing covers the screen, the worker draws the screen plus a few
  moves' worth, not a whole layer. Running out then costs what every paint
  cost before this change, and the background layer carries on. It used
  to cost a whole layer, 300+ ms at dpr 2. A layer begun for content that
  has since changed (tiles landed) is finished anyway and stands in. With
  streaming overlays, dropping it at every new tile meant no layer was
  ever finished.

## Where it ended

Worker milliseconds per frame (recording plus flush, p95) for one pan lap
on the national 1992 disc. The before column is `main`, the after column is
this branch. Everything ran in headless Chrome 156 on an M1 Pro, on a host
whose load average stayed between 30 and 180 throughout:

| configuration | z6 | z8 | z10 | worst after, z3–16 |
|---|---|---|---|---|
| DOM, dpr 1 | 19.8 → **7.4** | 37.2 → **11.0** | 64.1 → **11.0** | z9: 13.8 |
| Skia, dpr 1 | 18.2 → **7.9** | 31.6 → **15.5** | 36.1 → **15.6** | z10: 15.6 |
| DOM, dpr 1, terrain + hydro | 28.7 → **8.0** | 164.5 → **13.2** | 259.1 → **92.0** | z10: 92.0 |
| DOM, dpr 2 | 32.5 → **9.5** | 56.0 → **14.1** | 55.9 → **15.5** | z10: 15.5 |
| Skia, dpr 2 | 38.6 → **18.9** | 68.5 → **159.9** | 77.0 → **167.5** | z10: 167.5 |
| DOM, dpr 2, terrain + hydro | 42.9 → **14.4** | 332.9 → **52.7** | 480.2 → **173.1** | z9: 524.5 |

The DOM renderer meets the 16 ms target at every zoom from 3 to 16, at
device scale 1 and 2. Browser Skia meets it at device scale 1. It does not
at device scale 2 on zooms 8–11: it is worse than before there (160 ms
against 69 ms at zoom 8), and that is not explained yet. With terrain and
hydrography over Washington, zooms 9–11 still miss and vary widely from run
to run, because new tiles keep replacing the content a layer was being drawn
for.

The seam check passed in all six configurations (both renderers, device
scale 1 and 2, overlays on and off):

- **Fractional steps.** 0 differing pixels against the same-anchor control
  at every zoom, both renderers, dpr 1 and 2.
- **A layer swapped in at rest, same content.** 0 to 15 isolated pixels.
- **After long pans.** A few to a few hundred isolated antialiasing pixels.
  The most is with overlays, where the hydrography's translucent rivers
  are left uncut.

![Zoom 10 at device scale 2, captured mid-pan: the slid layer with labels drawn live over it](assets/sliding-the-map-without-seams/z10-mid-pan.png)

The check allows 0.2% of the window and no straight run longer than 120 px.
A crack or a stale strip runs the window's whole height.

What is not solved: the native host gets correct pixels and no speedup. A
layer whose key changed (new tiles landed mid-pan) stands in until the new
one is drawn, so streamed roads appear a few frames later than before.
Chrome 158 broke this desktop on this machine (`drawElementImage` now wants
`content=drawable`), so the measurements pin Chrome 156.

## Lessons

- **Make the reference the same input.** The first seam failures were data,
  not pixels. A comparison is only as good as its sameness.
- **Run the control before the theory.** "Float placement" was a plausible
  story for an hour. A re-draw at the slid layer's own anchor turned it into
  a measured one, and showed which differences it did *not* explain.
- **Grids belong to the world, not the frame.** Anything keyed on frame
  coordinates (cells, rounding, clip boxes) changes when the frame does.
- **A cull that drops points drops segments.** Ask what a filter does to
  the edges between the things it filters.
