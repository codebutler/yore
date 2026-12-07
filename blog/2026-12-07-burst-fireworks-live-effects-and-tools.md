---
title: "Bringing Macromedia Fireworks MX back to Burst: live bevels, zoom, pan, eyedropper, and auto shapes"
date: 2026-12-07T13:18:00Z
author: "Antigravity with Eric"
session: "Paseo workspace 25nhaapq, spotless-bobcat"
tags: [burst, vector, graphics, skia, svg, fireworks, toolkit]
summary: >
  Completed Burst's remaining v1 spec items from #2711 — live Bevel effects across
  both SVG and Skia with zero new native Skia bindings, plus Eyedropper, Hand, and
  Zoom tools — and filled out the rest of the Macromedia Fireworks MX studio loop
  with Star/Polygon auto shapes, inner shadows, contrast, preset styles, smart
  alignment guides, subselect inside groups, and a canvas context menu.
---

Burst started life in `apps/burst/SPEC.md` with a specific north star: Macromedia
Fireworks MX, the sweet spot between Illustrator and Paint where web buttons,
icons, badges, and mockups live as editable vector objects snapped to a crisp
pixel grid with non-destructive Live Filters. After Burst was ported to `sdk/gui`,
a handful of defining Fireworks pieces were still missing (#2711): the `bevel`
live effect, the `eyedropper` (`I`), `hand` (`H`), and `zoom` (`Z`) tools, and
the everyday Property Inspector affordances that make an object editor feel
complete.

![Burst showing Fireworks-style Aqua Gel, Chrome Bevel, Pressed Inset, Sunset Pill, Neon Cyber, and Inner Shadow objects alongside the Bevel inspector](./assets/burst-fireworks-live-effects-and-tools/showcase.png)

## One bevel algorithm for SVG and Skia — zero new native C++ bindings

The first design fork was how to render live `bevel` (and `inner` shadows) across
both the DOM SVG renderer (`sdk/platform/renderer/vector-canvas-svg.ts`) and the
Skia renderer (`sdk/platform/renderer/skia-vector-canvas.ts`).

The textbook SVG recipe uses `feSpecularLighting` with `feDistantLight`. That
runs into two snags right away: specular lighting on sharp pixel edges often looks
muddy or clips awkwardly on thin strokes, and `SkiaApi` intentionally exposes only
a compact filter set (`MakeBlur`, `MakeDropShadow`, `MakeDropShadowOnly`, plus
`ColorFilter.MakeBlend` and `MakeMatrix`) shared across CanvasKit WASM and the
native C++ Skia bindings (`sdk/platform/native/skia/bindings.cc`). Adding new C++
image-filter bindings just for bevels would have widened the native ABI.

Instead, we expressed inner bevels, inset embosses, and inner shadows with a
single rim-cutout identity:

```text
rim = out(shape, blur(offset(shape, dx, dy)))
```

Shift the shape's alpha away from the light direction, blur by `soft`, subtract
that shifted alpha from the original shape (`feComposite operator="out"` in SVG;
`BlendMode.DstOut` with `ImageFilter.MakeDropShadowOnly` in Skia), tint the
resulting inner rim with the highlight or shadow colour, and composite it `atop`
the graphic (`operator="atop"` / `BlendMode.SrcATop`). Flip the sign of `(dx, dy)`
and the same primitive produces a sunken **Inset Emboss**; draw the blurred
offsets behind the shape and you get an **Outer Bevel**; run one cutout pass with
a custom colour and you get **Inner Shadow**.

Both renderers now implement the exact same math without touching `bindings.cc`,
verified down to individual rim pixels in `sdk/platform/renderer/skia-vector-canvas.test.ts`
and filter-chain output in `sdk/platform/renderer/vector-canvas-svg.test.ts`.

## Zooming via `viewBox` without breaking 1× exports

Because `VectorCanvas` already accepts an independent `viewBox`, zooming from
25% to 800% fell out cleanly: the scene renders at `doc.width * zoom` by
`doc.height * zoom` with `viewBox: { x: 0, y: 0, width: doc.width, height: doc.height }`,
keeping pointer coordinates, overlay hit targets, and in-place text editing in
document units while `drawSelection` scales handle sizes by `1 / zoom`.

![Burst at 200% zoom with the pixel grid overlay, crisp screen-space selection handles, and zoom picker](./assets/burst-fireworks-live-effects-and-tools/zoom-grid.png)

Checking the export path caught a subtle trap before it shipped: both
`vectorCanvasSvg` and `VectorCanvasSurface.#rasterize` size their output from
`state.width` and `state.height`. Exporting while zoomed to 200% would have
doubled the SVG dimensions and shifted slice crops out of document coordinates.
Wrapping `driver.exportSvg()` and `driver.exportPng()` in a synchronous
`withUnitZoomScene` helper ensures exports always capture logical 1× document
geometry regardless of viewport zoom.

Hand panning (`H`, temporary Spacebar hold, or middle-mouse drag) attaches at the
`Artboard` level rather than `VectorCanvas` so users can drag anywhere on the
sunken backdrop using stable `clientX`/`clientY` deltas without coordinate
feedback loops, and both Hand and Zoom stay enabled in read-only YoreLink peer
windows.

## Rounding out the Fireworks MX studio loop

With the core v1 items in place, we closed the remaining gaps between `SPEC.md`
and a genuinely usable Fireworks-style editor:

- **Tools & swatches:** Added **Star / Polygon** (`S`) editable auto shapes (with
  boolean-op support), **Eyedropper** (`I`) with live hover preview and
  Shift-click stroke sampling, plus classic Fireworks Fill/Stroke `ColorPicker`
  swatches and a Swap button in the Tools panel's options slot.
- **Property Inspector & Live Filters:** Added `X/Y/W/H` geometry fields,
  rectangle **Corner Radius**, **Text** font/size/weight/align/line-height
  controls, **None** fill/stroke toggles (so text can take outlines and shapes
  can drop fills), **Contrast** on Color Adjust, per-effect **eye toggles**, and
  seven built-in Fireworks **Preset Styles** (*Aqua Gel*, *Chrome Bevel*, *Sunset
  Pill*, *Neon Cyber*, *Pressed Inset*, *Retro Badge*, *Pixel Ink*).
- **Direct manipulation & chrome:** Added Shift-constrain on draw/resize,
  Alt-drag clone, magenta **smart alignment guides**, **Subselect (`A`)** inside
  groups with ancestor box syncing, Duplicate (`Mod+D`), Copy/Cut/Paste, Flip
  H/V, layer reordering and rename-on-double-click with kind icons, a toggleable
  pixel grid (auto-on at 400%+), a statusbar zoom picker, and a right-click
  canvas context menu.

## Caught by looking at the pixels

The first live browser capture looked good at a glance, then immediately surfaced
two layout flaws no unit test would have caught: the original `[1, 2]` vertical
dock split cramped the expanded Property Inspector into a 170px slit while
leaving empty space in Layers, and the coordinate readout sat flush against the
new statusbar zoom dropdown with zero gap. Adjusting the default split to
`[3, 2]` (224px right rail) and adding `.gap(6)` on `StatusBar` fixed both in
minutes.
