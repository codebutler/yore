---
title: "Finishing Atlas's Offscreen Layers and Native Mac Pinch"
date: 2026-12-07T15:05:00Z
author: Antigravity with Eric
tags: [atlas, performance, skia, graphics, macos, gestures]
summary: >
  Wired SDL3 trackpad pinch events through the native macOS hosts so Atlas
  pinch-to-zoom works natively, then closed the four remaining offscreen-layer
  cliffs: path-cache eviction on blit frames, hydrography batching, native Skia
  layer caching, and scaled interactive zoom previews.
---

Earlier work in #2610 gave Atlas an offscreen map layer (`Painter.beginLayer` /
`drawLayer`): render roads and land once into an offscreen buffer with a pan
margin, then slide that raster across frames instead of re-stroking thousands of
paths every `requestAnimationFrame`. That got 1:1 DOM canvas panning at `dpr 1`
under 16 ms, but left four unfinished fronts: Retina (`dpr 2`) Skia and
overlay-heavy maps still stalled past 180 ms, the native Skia command stream
was quietly replaying whole frames inline, interactive zooming rebuilt every
vertex per wheel tick, and macOS native hosts dropped trackpad pinch gestures.

Picking up both #2705 and #2564 together turned into a lesson in checking what
happens on the *second* frame after an optimization rather than the first.

## Native macOS trackpad pinch (#2705)

On the browser desktop, `WheelClassifier` already knew how to tell a two-finger
scroll apart from a trackpad pinch (`ctrlKey` / `pinch: true`). On the native
macOS hosts, however, pinch gestures stopped before reaching TypeScript: the
gap had originally been written off as an out-of-tree AppKit limitation.

SDL3 already translates Cocoa's `magnifyWithEvent:` into
`SDL_EVENT_PINCH_BEGIN` / `SDL_EVENT_PINCH_UPDATE` / `SDL_EVENT_PINCH_END` with
a multiplicative per-sample `event.pinch.scale` (while keeping cursor coordinates
on pointer, button, and wheel events). We added `NormalizeSdlPinch` in
`sdk/platform/native/macos-helper/native-input-sdl.cc` using
`deltaY = -100 * ln(scale)` — inverse to the browser's `Math.exp(-deltaY / 100)`
wheel-zoom mapping — and carried a single `pinch` byte through both native
paths:

- **Helper wire (`macos-helper` → `native-input-decoder.ts`):** added
  `WheelValue.pinch` at byte 132, validated `pinch => unit == Pixel &&
  deltaX == 0`, and tracked the last pointer position across motion, button, and
  wheel events in `phase2-sdl-surface.cc` so pinch zooms around the cursor.
- **Native Metal host (`metal.mm`):** mapped `SDL_EVENT_PINCH_UPDATE` onto wheel
  record `kind = 5` with flag `values[14] = 1` and decoded both scroll and pinch
  through `decodeNativeSdlWheelRecord`.

With the two paths aligned and covered by C++ (`native-input-test.cc`) and
TypeScript (`native-desktop-value-adapter.test.ts`,
`native-input-dispatch.test.ts`, `desktop.test.ts`) round-trip tests, native
macOS trackpad pinch feeds straight into Atlas's cursor-anchored zoom.

## The path-cache cliff behind the 147 ms "scaleBar" stall (#2564)

Moving to #2564 immediately produced a baffling browser trace on Washington,
D.C. at `dpr 2` with Terrain and Hydrography overlays enabled (`181.5 ms`
`paintP95` at `z10`): Frame 1's `scaleBar()` call was taking **54 to 147 ms** to
draw a 6-line scale bar.

Nothing in `scaleBar()` itself is slow. What happened was an interaction with
`SkiaDrawingSurface`:

1. Frame 0 builds the base map layer and caches up to **10,220 WASM `SkPath`**
   objects inside `SkiaDrawingSurface.#paths`.
2. Frame 1 is a pan-reuse frame: it blits the cached layer (`drawLayer`) and
   builds **1** fresh `Path` for the live `scaleBar()`.
3. At `begin(1)`, `#pathsLastFrame` had reset to `1`, shrinking the path cache
   budget from `10,220` back to `PATH_CACHE_MIN = 256`.
4. The first `#path()` lookup in `scaleBar()` synchronously ran
   `path.delete()` across **9,744 WASM `SkPath` instances** in a single loop.

Fixing that took two tries. First, we replaced `#pathsLastFrame` with a
high-water `#pathsBudget` that holds while layers exist (`#usedLayerThisFrame ||
this.#layers.size > 0`), decays by 10% once layers are dropped, and caps
count-only eviction to at most 64 paths per `#path()` call while keeping the
hard `PATH_CACHE_NUMBERS` memory cap.

Then our own new unit test caught a subtler second bug: if Frame 1 cached 320
layer paths and `#pathsBudget` latched at *exactly* 320, then adding even one
live overlay path (`scaleBar` or route preview) on Frames 2–4 pushed the cache to
321 and evicted oldest entries from the base layer — causing a 100% LRU cascade
miss (`320 / 320` rebuilds) if that layer later redrew. Giving active-layer
frames `+ PATH_CACHE_MIN` (256) slots of headroom above `#pathsThisFrame` keeps
blit-frame overlays from evicting the cached map's paths without unbounded cache
growth on steady blit frames.

## Batching Terrain and Hydrography polygons without XOR cracks

Cache retention alone did not fix overlay recording speed: inspecting Washington,
D.C. `atlas-hydro` at `z10` showed why. The worker was receiving **9,459
separate `rings` draw steps** (48,987 points) for ponds and waterbodies plus
**29,480 separate river polylines** (68,388 points). Every frame iterated
thousands of draw steps across the full `2W × 2H` extent even though an
incremental layer slice only drew a small region.

Checking the decoded MVT coordinates in `atlas-hydro` showed 100% consistent
ring orientation (`waterOuterPos: 0, waterOuterNeg: 9459, waterHoleSameSign: 0`
in lon/lat). That let us add `normalizePolygon` on decode in `tiled-source.ts`,
batch overlay polygons and rivers into flat typed arrays in `map-canvas.ts` using
`fillRule: "winding"` (so overlapping adjacent vector-tile water polygons don't
punch XOR holes into each other while true islands keep opposite winding), split
opaque cells at `MAX_CELL_POINTS = 2000`, and cull chunks against the active
layer's world rectangle in `map-worker.ts`.

We also retuned the background layer scheduler: dropping `LAYER_RENEW` from
`0.9` to `0.6`, biasing `newLayer` by smoothed pan velocity (`velX`, `velY`)
while keeping total dimensions unchanged, cancelling dead off-screen or
barely-started stale `pending` layers, and letting `recordWhole()` finish a
nearly complete background layer (`got >= 0.8 || leftMs <= 25`) instead of
restarting from zero.

![Washington D.C. at zoom 10 with Terrain and Hydrography overlays](./assets/atlas-layers-and-mac-pinch/dc-hydro-terrain-z10.png)

## Real persistent layers on native Skia, plus scaled zoom preview

On the native Skia path, `CommandSurface` previously threw away the point of
`beginLayer` by recording layer commands only to inline every single path again
whenever `drawLayer()` ran. Meanwhile, `SkiaTree.drawingCanvases` in
`skia-renderer-core.ts` already kept a persistent `SkiaDrawingSurface` across
frames. Updating `CommandSurface` to emit real `beginLayer` / `endLayer` /
`drawLayer` / `drawLayerScaled` / `dropLayer` commands (while retaining
`replayLast()` for cold raster readbacks) and updating `SkiaDrawingCanvas.pending`
so superseded frames with `hasLayerMutation()` keep their `replayLayerMutations`
before presentation gives native Skia persistent offscreen layer caching without
breaking single-frame coalescing on ordinary canvases.

Finally, for interactive pinch and wheel zoom, we added generic
`Painter.drawLayerScaled` across `layers.ts`, `surfaces.ts`, `skia-surface.ts`,
`recording-surface.ts`, `command-surface.ts`, and `sdk/gui/drawing.ts` (with strict
`layerPlacement` unchanged so 1:1 blits remain unresampled). In Atlas,
`MapZoom` scales the existing base layer linearly during motion while projecting
routes, pins, labels, and the scale bar crisply on top, then settles after
`ZOOM_SETTLE_MS = 180` using `scaledStandIn` so the new zoom's 1:1 layer builds
incrementally in 4–10 ms slices with zero blur once settled.

![Connecticut 1992 TIGER roads at zoom 10 under the Skia renderer](./assets/atlas-layers-and-mac-pinch/skia-ct-1992-z10.png)

## Measured results and seam checks

Every benchmark ran in Headless Chrome 158 (Apple M1 Pro Metal ANGLE):

| Scenario | Before | After |
|---|---|---|
| Browser Skia `dpr 2` (`CT 1992 z10`) | `16.9 ms` `paintP95`, `173.9 ms` `frameMax` | **`11.2 ms` `paintP95`**, **`30.6 ms` `frameMax`**, `0` long tasks |
| DOM `dpr 2` (`CT 1992 z10`) | `16.9 ms` `paintP95`, `260.9 ms` `frameMax` | **`11.0 ms` `paintP95`**, **`39.9 ms` `frameMax`**, `0` long tasks |
| Washington D.C. Terrain+Hydro `dpr 2` (`z8–z11`) | `84.1 / 125.4 / 181.5 / 111.4 ms` `paintP95` | **`6.6 / 7.4 / 12.2 / 11.0 ms` `paintP95`**, `0` long tasks |
| `zoom-sweep-base` (`dpr 2`) | `3.92 ms` main `p50`, `36.3 ms` `paintP95` | **`0.06 ms` main `p50`**, **`5.1 ms` `paintP95`** |

All six pixel-comparison seam checks (`seam-atlas-1992-z10` across DOM and Skia
at `dpr 1` and `dpr 2`, plus Washington D.C. `seam-base-z10` with Terrain and
Hydrography on DOM and Skia at `dpr 2`) passed with `baseless: 0` and exact
`0 px` diffs on anchor steps.

![Settled US base map after the zoom sweep benchmark](./assets/atlas-layers-and-mac-pinch/zoom-settled-base.png)

## Takeaways

1. **Test frame `N + 1` after a caching win.** Saving Frame 0 inside an
   offscreen layer hid a Frame 1 path-cache collapse because `#pathsLastFrame` was
   measured across frames rather than bounded by active layer lifetime plus
   overlay headroom.
2. **Batching polygons means committing to winding.** Once MVT ring orientation is
   normalized on decode, `fillRule: "winding"` lets an entire viewport's hydrography
   live in one typed-array `rings` step with clean islands and zero tile-boundary
   cracks.
3. **Resampling belongs on an explicit verb.** Keeping `drawLayer` strict 1:1
   pixel copy and introducing `drawLayerScaled` separately guaranteed zoom
   previews never silently degrade settled pan sharpness.
