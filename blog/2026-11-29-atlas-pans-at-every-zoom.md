---
title: "Panning a whole country's streets"
date: 2026-11-29T19:44:04Z
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: https://github.com/codebutler/yore/pull/2563
tags: [atlas, tiger, performance, worker, skia, measurement]
summary: >
  Panning Atlas on a national TIGER year was smooth at the extremes and
  crawled in between: around zoom 6, 8 and 10 a frame took up to 200 ms.
  A pan trace attributed it to the overview drawing lines stored at a
  twentieth of a pixel, to rebuilds that built and cloned 10^5 arrays on the
  page, and to a 256-entry path cache that a 640-path frame thrashed. The
  middle zooms now cost 2.5 to 10 times less a frame and hydrography no
  longer rebuilds the map per tile. Zoom 8 and 10 still miss a 16 ms frame
  (about 30 ms, more with real terrain and water), all of it stroking on
  screen; its fix is named but not in this change.
---

Panning Atlas on a national TIGER year was slow, but only at some zoom
levels: at the country and at the street it was fine. That turned out to
be the whole clue.

## Measure first, with a floor

Atlas already had a draw recorder (`yore.atlas.perfDebug`) and a pan
benchmark from the work that put a national street atlas on a CD. Neither
could answer the question, because neither knew what a *pan* was. The
recorder kept draws; the painter worker's cost was a console line; the
street worker's answers were invisible. So the first commit adds nothing but
a trace: `localStorage["yore.atlas.panDebug"]="1"` groups draws into pans
and keeps, per pan, every page draw (reuse or rebuild, and the main-thread
stages of a rebuild: backdrop, water, history, roads, route, places,
businesses, labels, post), every frame the painter worker drew (recording
time by step kind, paths and points stroked, a frame's first paint against
the paints that only shift it), and every street-worker answer (round trip,
the worker's own time, held or shown). `yoreAtlasPan.dump()` hands it back.

The benchmark grew a road-zoom ladder: go to zoom N over Hartford on the
national 1992 disc, wait, pan one lap, for N from 3 to 16.

The first table was striking and wrong in an instructive way. Every zoom's
median frame was 33 ms, including zoom 3, where a paint took 2 ms. The pan
was driven through CDP: a mouse move, then `sleep(16)`. A round trip plus
the sleep lands a move about every 34 ms, so the benchmark measured itself.
The static control printed nothing at all, because a still map paints no
frames. The fix was to drive the pan from inside the page, one `panBy` per
`requestAnimationFrame`, and to keep a zoom-3 pan as the control row in
every run. With that, the floor was 16.7 ms, the display, and the shape of
the problem stood out:

| road zoom | 3 | 4–5 | 6 | 7 | 8 | 9 | 10 | 11 | 12–16 |
|---|---|---|---|---|---|---|---|---|---|
| worker ms per frame (p95) | 3 | 7 | 120 | 57 | 163 | 44 | 79 | 29 | ≤ 14 |
| points stroked | 5k | 151–187k | 893k | 386k | 924k | 304k | 631k | 207k | ≤ 86k |

The bad zooms are exactly where the street disc changes what it draws:
lines.bin's overview levels below zoom 10 (level 0 to z7, level 1 at z8–9),
then the store's tiles from zoom 10.

## A twentieth of a pixel

The store tiles from zoom 10 up are simplified on the fly at half a pixel of
the zoom. The overview was not: the worker sent lines.bin's levels as
stored, Douglas–Peucker at 100 m and 20 m. At zoom 6 a pixel is about 1.9 km,
so 100 m is a twentieth of a pixel, and every one of 893k points was
stroked on every frame of a pan.

The obvious fix was to simplify each line at half a pixel and drop a line
that collapses to nothing. It made zoom 4 and 5 fast and, as the benchmark's
own numbers showed once someone read them, empty: 4,934 points, which is
the state outlines and nothing else. lines.bin stores graph edges, split at
every intersection; at zoom 4 nearly every edge is shorter than half a
pixel, so every one was dropped, and so was every Interstate. The screenshot
would have shown it; the table did too, for anyone who asked why zoom 4 had
fewer points than zoom 3 plus roads.

The real fix joins first. `mergeLines` walks each class's edges end to end
through their shared points, starting at the ends of roads and at
intersections, then takes loops whole, so a road split at every crossing
comes back as a few long polylines. Those are simplified at half a pixel,
and only a polyline whose every point lies within half a pixel of its first
(an isolated speck, which a round cap of any road width covers) is left out.
A straight street of twenty blocks becomes two points. The store tiles get
the same treatment: at zoom 10, Connecticut's 185k chains become 60k lines
and 388k points become 187k.

![Zoom 8 over Connecticut on the national 1992 disc, before: 924k points stroked a frame](assets/atlas-pans-at-every-zoom/z8-before.png)

![The same view after: 231k points, the same picture (1% of pixels differ, single-pixel shifts along roads)](assets/atlas-pans-at-every-zoom/z8-after.png)

A reviewer then asked a question the tests had not: does the result depend
on the view? It did. The worker joined whatever edges the view's box
returned, so a pan that moved the box could join the same road differently
and move it by up to half a pixel between rebuilds. The overview is now
drawn per lines.bin cell, all of a cell's edges whatever the box, and kept
per cell, level and zoom in the worker's LRU beside the store tiles. A test
pans two boxes over Connecticut and checks that the roads in both are
identical; swapping the box-cut version back in fails it.

## The page's long tasks

A rebuild at zoom 10 spent 34 ms projecting roads into screen pieces and
another 34 ms posting them. Each piece was its own `number[]`, built one
`[x, y]` tuple per point, and the frame went to the painter worker as a
structured clone of 300,000 small arrays. Street batches now project
straight into one flat list per class (`FlatPieces`: an `xy` array and the
piece starts), with the projection written as one affine map of
microdegrees. Long tasks during pans went from five per lap at zooms 6, 8
and 10 to none at any zoom.

## 256 paths

With the points down, zoom 10 still recorded slowly. The painter's Skia
surface keeps built paths in an LRU of 256. Atlas strokes each line step as
one path per 128-pixel screen cell, about 640 paths at zoom 10, so every
paint rebuilt every path from its recipe. The cache now keeps at least
what the last frame drew, up to a maximum (8,192 at first; see below) and about 16 MB of points, and
never fewer than the old 256, so a canvas that draws new paths every frame
holds no more stale ones than before. An isolated A/B on the final tree:
zoom 10's shift paint p95 went from 35 ms to 22, zoom 11's from 18 to 11.

## What did not work, and what is left

Culling off-screen cells in the worker changed nothing: Skia already
rejects a path whose bounds are off the surface, and a build that reaches
half a screen past every edge is mostly culled for free. It was measured
and reverted.

What remains is stroking what is on the screen. In the default window a
frame at zoom 8 or 10 still costs about 30 ms of worker time (18 at zoom
6), so those zooms miss a 60 Hz frame. A larger window costs more: on a
1500×900 window at zoom 10, measured before the last three commits, a frame
that only moves the last build took about 41 ms to record and 19 to flush,
745k points of local streets, round-capped and round-joined. With real
terrain and water data on (the Chesapeake sample discs) zoom 10 draws about
10,000 paths a frame; a shift paint takes about 76 ms and a rebuild 235. Butt caps and bevel joins cut
that by a third in an A/B, and look it: square road ends and notched
corners. The right fix is to stop re-stroking a frame that only moved:
draw the build once into an offscreen image the size of its margin, and
let a pan blit it. That is a new drawing primitive every renderer has to
implement, not an Atlas change, so it is the follow-up rather than part of
this one.

## Hydrography, and the rebuilds nobody asked for

Measuring with every overlay on turned up one more cause. A pan lap with
hydrography on made 30 to 37 full rebuilds; with any other overlay, or
none, it made 5. The terrain and hydrography overlays are tiled, and their
`signature` (the thing the engine compares to decide whether it may move the
last build) was the set of tiles collected for the screen. Every tile edge a
pan crossed changed it, and every tile that landed, on screen or not,
asked for a draw. They now do what the street source learned to do: load
the pan's margin, keep the shown set while it still covers the screen,
take the newer one in when the engine rebuilds anyway, and ask for a draw
only when a tile lands on screen. Over the Chesapeake, where the sample
terrain and hydrography discs have data, a pan lap is back to 5 rebuilds,
the page's busy time per pan fell from 1.2–1.9 s to 60–110 ms, and its 17
to 21 long tasks are gone. A first version kept another place's tiles
after a jump (with none of the new screen's loaded, "covers the screen"
was vacuously true); a set must now hold some of the screen's tiles to be
kept. That overlay data also showed a frame of 10,000 paths, past the
paths cache's first maximum of 8,192; it now holds 32,768.

## The numbers

National 1992 disc, Hartford, a 1280×577 page at device scale 1 on an M1
Pro (ANGLE Metal), DOM renderer, one `panBy` per animation frame, median of
two runs. "Worker ms" is the painter worker's recording plus flush at the
95th percentile, the frame's cost. The frame gap is what was presented; the
machine was shared with CI virtual machines (load average 15 to 20), and
the zoom-3 control row, whose worker cost is 2 ms, shows a 33 ms frame p95
too: frame gaps at 33 to 50 ms where the worker needs under 10 (zoom 12 to
16) are the shared host, not the map.

| zoom | frame p50 | frame p95 | worker ms/frame p95 | main max | long tasks | points |
|---|---|---|---|---|---|---|
| 3 | 16.9 → **16.8** | 33.7 → **33.5** | 2.6 → **2.4** | 0.6 → **0.5** | 0 → **0** | 4934 → **4934** |
| 4 | 33.3 → **17.3** | 68 → **34.9** | 7.4 → **5.7** | 30.1 → **3.1** | 0 → **0** | 187469 → **13482** |
| 5 | 49.6 → **25** | 68.7 → **50.7** | 7.2 → **2.5** | 16.6 → **1.2** | 0 → **0** | 150953 → **17039** |
| 6 | 33 → **18** | 128.3 → **67.2** | 119.6 → **17.9** | 110.5 → **4** | 4 → **0** | 892735 → **124553** |
| 7 | 33.2 → **17** | 67.6 → **34** | 56.9 → **12.8** | 42.3 → **3.7** | 0 → **0** | 386057 → **77861** |
| 8 | 102.1 → **22.5** | 181.7 → **33.4** | 162.9 → **30.5** | 88.1 → **7.1** | 3.5 → **0** | 924341 → **230527** |
| 9 | 40.5 → **17** | 47.5 → **33.8** | 44 → **13.8** | 21.8 → **3.4** | 0 → **0** | 303608 → **104409** |
| 10 | 53.3 → **25.2** | 99.6 → **66.4** | 78.8 → **30.7** | 73.5 → **17.3** | 5 → **0** | 630981 → **308262** |
| 11 | 24.7 → **16.9** | 35.7 → **34** | 29 → **15** | 22.2 → **3.9** | 0 → **0** | 207201 → **118855** |
| 12 | 16.7 → **22.6** | 26.5 → **50.8** | 14 → **8.1** | 6.2 → **1.9** | 0 → **0** | 85610 → **52217** |
| 13 | 16.9 → **16.8** | 33.8 → **26.1** | 7.2 → **5.1** | 2.4 → **2.3** | 0 → **0** | 35397 → **23134** |
| 14 | 16.8 → **16.8** | 33.7 → **33.6** | 5.4 → **3.1** | 1.2 → **0.7** | 0 → **0** | 16548 → **11866** |
| 15 | 17.1 → **17.2** | 33.8 → **50.6** | 3.9 → **2.9** | 0.8 → **0.6** | 0 → **0** | 8820 → **7260** |
| 16 | 16.8 → **16.9** | 26 → **33.7** | 3.4 → **2.8** | 0.7 → **0.9** | 0 → **0** | 6361 → **5786** |

On the Skia renderer zoom 6, 8 and 10 went from a 128, 192 and 110 ms
frame p95 to 18, 28 and 31. At a real device scale of 2, worker time per
frame at zoom 6, 8 and 10 went from 123, 461 and 267 ms to 31, 43 and 43.
The Built-in map was never slow (under 10 ms a frame at every zoom,
unchanged).

## Lessons

- **Find the benchmark's floor before reading its numbers.** A CDP-driven
  pan that sleeps 16 ms between moves can never show a frame under 33 ms.
  An in-page rAF loop and a control row that should be at the floor made the
  slow zooms obvious and the fast ones honest.
- **Read the counts, not just the times.** The speed-up that deleted every
  Interstate at zoom 4 was in the table as a point count lower than the
  backdrop's. A screenshot diff would have caught it; so would asking why.
- **A simplification must not depend on the query.** Joining what a box
  returns makes a road move when the box moves. Simplify a stable unit (a
  tile, a cell) and cache it.
- **A cache sized by count is sized for someone else's workload.** 256 was
  plenty until one canvas drew 640 paths a frame; "what the last frame drew"
  is the bound that follows the caller.
