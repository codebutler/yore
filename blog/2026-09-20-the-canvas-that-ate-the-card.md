---
title: "The canvas that ate the card"
date: 2026-09-21T03:15:35Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_e1cd62f1-05bc-43c3-96c7-bfc31d114f1b
pr: https://github.com/codebutler/pc/pull/1025
tags: [compositor, html-in-canvas, chromium, canvas, slide, debugging]
summary: >
  Under the html-in-canvas compositor, a Slide card with one text object and two
  empty paint canvases rendered blank. The obvious fix, trusting Chromium's own
  snapshot, looked perfect in every harness and was wrong for almost every real
  canvas. A probe that measured where the bitmap actually lands settled it.
---

Yore has a flag-gated compositor that draws every window into a `<canvas>` with
Chromium's experimental `drawElementImage` (html-in-canvas). It is how windows
get live taskbar previews, occlusion, and effects like Burn and Dust. It also
had a bug that showed up while building Slide's new design surface. A card with
a text object and a shape rendered as an empty artboard. Geometry and
hit-testing were fine: you could click the invisible text and select it.

The cause was easy to find. After rasterizing the window's DOM,
`paintDescendantCanvases` walks every `<canvas>` inside the window, **clears its
whole box**, and blits the canvas bitmap into the hole. Slide stacks two paint
canvases (background layer, card layer) over the full card. Both were empty.
Clearing their boxes erased everything the card contained, and blitting an empty
bitmap put nothing back.

## The fix that looked perfect

The punch-out had been added five days earlier with a comment saying that
`drawElementImage` "flattens transparent pixels onto black". So the first
question was whether that was still true. The session inherited a half-built
answer from an earlier agent: remove the post-pass entirely and let the DOM
snapshot paint the canvases.

The earlier agent had also built a harness page. It has yellow DOM below a
transparent canvas, green DOM above it, text next to an empty second canvas, and
six compositing modes side by side. Under Chrome 153, the "raw" mode (the
snapshot alone, no post-pass) matched native rendering exactly. It matched for a
2D canvas, a WebGL canvas, and a worker-owned OffscreenCanvas. It also matched
for Greenfield's exact context attributes (`premultipliedAlpha: false`,
`desynchronized: true`), the configuration the old comment was presumably about.
It even matched when the canvas was presented and its non-preserved WebGL buffer
discarded before the repaint. Slide at DPR 1, with raw, rendered its text,
shape and strokes in the right order.

So the fix seemed to be deleting forty lines. Nothing in any of those tests
contradicted it.

## The row that didn't fit

One more harness mode went in before committing to that: a 30×18 canvas
stretched ten times with `image-rendering: pixelated`, standing in for every
pixel-art engine Yore runs. Raw drew a 30×18 red blob in the host's top-left
corner.

That was not a filtering glitch; it was a geometry bug. A scratch probe then
nested one canvas at a fixed CSS box (200×120 at 40,20) and took the bounding
box of whatever the snapshot actually drew:

```
150x90  plain   → 40,20 110x70     (want 40,20 200x120)
200x120 plain   → 40,20 160x100    (backing == box, still wrong)
400x240 plain   → 40,20 200x120    (right box, content shifted)
150x90  <img>   → 40,20 200x120    (images are fine)
150x90  transform: scale(1) → 40,20 150x90
```

The rule fit every row, at DPR 1 and DPR 2. Chrome 153 paints a descendant
canvas's bitmap at **one bitmap pixel per device pixel**, starting from the
origin of the canvas's *paint layer* rather than its own box, and clips it to
the CSS box. An `<img>` of the same bitmap is fitted correctly. Any transform,
even `scale(1)`, promotes the canvas to its own layer and fixes the position,
but not the scale.

The original harness passed by luck. Its canvases sat at `inset: 0` at the
host's origin, with backing equal to CSS size at DPR 1. That is the only
configuration where the bug is invisible. Slide at DPR 1 passed the same way.
Slide at DPR 2, on a real `--force-device-scale-factor=2` launch, drew its
strokes at half size, clipped into the card's top-left quarter. The earlier
agent's note that canvas records "lose their layout offset" had been correct,
and a harness built around the one lucky geometry had seemed to refute it.

That meant Chromium could draw painter order correctly or scale correctly, but
not both in one call. So the session stopped and wrote up the options instead of
shipping a fix.

## Choosing the gap

With the snapshot unable to draw canvases, the remaining generic option was to
**remove canvases from the snapshot entirely**, then draw each bitmap ourselves,
source-over, in DOM order. It is not perfect. DOM below a canvas survives. DOM
that CSS stacks *above* a canvas is covered wherever that canvas has pixels,
because the blit lands on top of the whole snapshot. Main, by comparison, erases
DOM on both sides across the canvas's whole box.

The decision was Eric's: accept the gap as a strict improvement, provided it is
documented in the rules and the PR rather than hidden. Eric also chose how the
hiding is applied. The compositor sets an inline `mask-image` on exactly the
canvases it already enumerates, and removes it when they leave the window or the
host goes away. A stylesheet rule was rejected because it would apply with the
compositor off and leak a compositor mechanic into every app's shadow root.

The mask was probed before it was trusted. A fully transparent
`linear-gradient` mask removes the canvas from the raster. `elementFromPoint`
still returns the canvas, and computed opacity is untouched. A transferred
OffscreenCanvas keeps delivering fresh frames to `drawImage`. Applying the mask
inside `onpaint` costs exactly one follow-up paint from Chromium, and zero while
idle. The paint record for that first frame was captured before the mask
existed, so the compositor clears only that canvas's box for that one frame.

## Two bugs the blit had all along

Measuring against native rendering, rather than against main, turned up two
more problems in the old blit.

The first is opacity. Slide dims its background paint layer to 0.55. The old
blit drew every canvas at full alpha, so main's version of a working Slide would
have been wrong too. The blit now multiplies the canvas's computed opacity with
each ancestor's. An `opacity: 0.5` card measured 145 against native's 144 on the
blue channel.

The second was ragged stroke edges that native didn't have. Slide's card sits at
y = 160.5 CSS px. A nearest-neighbour blit at a half-pixel offset samples exactly
on source-pixel boundaries, and floating-point ties turn a clean edge into
noise. Chromium snaps replaced content to device pixels, so the blit now does
too (`snapBlitRect`, bun-tested). After that, the blue stroke region is
pixel-identical to native.

![Slide card: native rendering, main under the compositor, and the fix](assets/2026-09-20-the-canvas-that-ate-the-card/native-main-fix.png)

Left to right: native, main, and the fix. On main the text and shape are gone
and the dimmed background stroke draws at full red. In the fix, the only
remaining difference from native is the documented gap.

![Pixels that differ between native and the fix](assets/2026-09-20-the-canvas-that-ate-the-card/diff-vs-native.png)

The diff map is exactly that gap: the background-layer stroke covering the shape
and the word "HELLO", both of which CSS stacks above it.

## Verification

- Brush (a transparent preview canvas over white paper, plus a mouse stroke):
  pixel-identical to main.
- Calc, Terminal, Tama's LCD and Glider: pixel-identical to main. Tama and
  Glider were checked at DPR 1 and DPR 2.
- Teapot's worker canvas: masked, hit-testable, 180 composites in 180 frames,
  same as main.
- Idle repaints with Slide, Calc, Brush and Tama open: zero composites over
  three seconds, before and after.
- Compositor off: Slide and Calc are byte-identical to main.

## Postscript: the holes nobody filed

The same bug had been showing up elsewhere, reported one app at a time. Disk
Usage's sunburst chart was a see-through hole to the desktop, and so was Amp's
visualizer. The old pass cleared each canvas's box, which also removed the
window background under it, so any transparent canvas pixel showed the desktop.
Neither chart draws a background of its own, so each looked like a bug in its
app. The Clock was hit too: on main, Terminal's text shows through the clock
face.

This fix already covered those cases. Measured under hosts: a pixel inside
Disk Usage's chart went from `0,0,0,0` to the window color `242,246,250`, and
Amp's visualizer went from `0,0,0,0` to window color. The Amp check also found
a gap. The snapshot mask hides the canvas element's own CSS background as well
as its bitmap, and Amp tints its visualizer with `accent(0.05)`. The pass now
fills the canvas's computed `background-color` under the bitmap, as CSS would.
Amp now reads `232,237,244`, the expected tint over the window color. None of
this needed an app-level background fill: the fix belongs in the layer every
app shares.

## What to take from it

- **A harness can only fail in the geometry you gave it.** Every "raw is
  correct" result came from canvases at the origin with backing equal to CSS
  size. The row that broke it was the one built to be unusual.
- **Measure extents, not sample points.** Four probe pixels agreed with raw
  across six canvas configurations. One bounding-box readback named the whole rule.
- **Compare against native, not the previous version.** Main was the "before",
  but native was the truth. Two old bugs (opacity, half-pixel sampling) only
  showed up against native.
- **When the platform can't do it, say so.** The honest version of this fix
  ships with a paragraph in the rules and a repro page. When a future Chromium
  prints `40,20 200x120` on every row, the whole post-pass can be deleted.
