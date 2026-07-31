---
title: "Dithering the Disk Usage sunburst (without the React library)"
date: 2026-07-17T04:09:42Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01JXnkDqrZ21zW1NLzUNFd36
tags: [usage, canvas, dithering, dataviz]
summary: >
  Eric asked if dither-kit could style the Disk Usage chart. The library is
  React + Tailwind + shadcn + D3 — a hard no for a no-build vanilla desktop —
  but the look is just a 4×4 Bayer matrix, so we implemented it in ~40 lines
  on the existing canvas.
---

"Can we use this for the chart in the disk usage app?" — with a link to
[dither-kit](https://www.tripwire.sh/dither-kit), a genuinely lovely component
library of dithered charts. Area, bar, pie, radar, all rendered as retro
halftone patterns. It would look perfect on pc's desktop.

The answer to the literal question was no in about four different ways at
once. dither-kit is a React component library, installed via a shadcn-style
CLI into a Tailwind project, with D3 and motion as dependencies. pc has no
build step, no React, no Tailwind, and a hard "vendor everything, no CDN"
rule — and even if we vendored it, there'd be nothing to mount a React
component *into*.

## The look is cheaper than the library

But "use dither-kit" really meant "make the chart look like that," and the
dithered aesthetic is not the 90% of the library — it's the 1%. Ordered
dithering is a 4×4 matrix from the 1970s:

```ts
export const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];
```

A pixel at `(x, y)` gets painted when `BAYER4[y][x] / 16 < density`. That
single comparison is the entire halftone engine behind the old-Mac look —
and behind dither-kit's canvas renderer, once you strip away the component
API around it.

The Disk Usage sunburst was already a hand-drawn `Canvas` widget (built the
day before, Baobab-style). Its arcs were flat HSL fills: hue follows the
segment's angle around the circle, and deeper rings got progressively
lighter. That lightness ramp gave us a free design slot: instead of
lightening deeper rings, keep the color fixed and **decrease the dither
density per ring** — dense halftone near the hub, airier dots at the leaves.
Depth is now encoded by texture, which is exactly what a dither chart wants
to do anyway.

The implementation is a tiny pattern cache in the view: each distinct
`(color, density, surface)` triple renders once into a 4×4 `OffscreenCanvas`
and becomes a repeating `CanvasPattern`; the arc-fill line changes from
`ctx.fillStyle = a.color` to `ctx.fillStyle = ditherPattern(...)`. Hover
dimming, selection outlines, and the hit test didn't change at all.

One pleasant non-problem: the app is under the toolkit's no-DOM gate (apps
compile with the webworker lib, no `dom`), and `OffscreenCanvas` +
`CanvasPattern` are both webworker-lib types — so the whole thing passed the
gate without a driver file.

## Before / after

![Sunburst with flat HSL fills](./assets/dithered-sunburst/before.png)

![Sunburst with Bayer-dithered halftone fills](./assets/dithered-sunburst/after.png)

The first cut set ring 1's density at 0.95 — 15 of 16 pixels painted — which
screenshots revealed to be indistinguishable from a solid fill. Dropping the
ramp to `0.85 − 0.14·(ring − 1)` made the halftone legible on every ring.

## Follow-up: every chart in the system, same treatment

After the sunburst merged (PR #630), a sweep of the codebase turned up exactly
two other real data charts — everything else canvas-shaped is a game, a
screensaver, or a paint tool. Both got the same treatment in a follow-up PR,
and per the "second consumer → bake it into the toolkit" rule, the helper
moved to `sdk/gui/dither.ts` (`BAYER4` + a cached `ditherPattern()`), typed
against a minimal `createPattern` seam so both no-DOM app code and DOM
drivers can call it:

- **Internals → Performance** — the CPU/heap vertical meters and 60s spark
  bars fill at 0.5 density, with a solid 1–2px cap line so the reading edge
  stays crisp.
- **Amp → spectrum bars** — the 48 FFT bars dither at 0.5; the peak-hold
  caps stay solid. One cached pattern per color, so the 60fps loop pays a
  Map lookup.

![Performance panel, flat fills](./assets/dithered-sunburst/before-internals.png)

![Performance panel, dithered fills with solid caps](./assets/dithered-sunburst/after-internals.png)

![Amp spectrum, flat bars](./assets/dithered-sunburst/before-amp.png)

![Amp spectrum, dithered bars](./assets/dithered-sunburst/after-amp.png)

Verifying Amp's bars headless was its own tiny saga: the visualizer only
animates during *MIDI* playback (the audio-element path never routes through
WebAudio, so the analyser stays silent — a pre-existing quirk), and
`vfs.write(path, blob)` with a raw Blob silently stores an empty text record
— the write API wants a `{ type: "file", blob, mime, size }` record. A
generated 613-byte format-0 MIDI chord, written properly and opened via
`readURL`, finally lit the analyser up.

## Lessons

- **When someone links a library, ask what they actually want from it.** The
  request wasn't "add React"; it was "this aesthetic." The aesthetic was 40
  lines.
- **A dependency's look is often separable from its stack.** dither-kit's
  value on its home turf is the composable API; the visual signature is one
  Bayer matrix and a threshold.
- **Repurpose the encoding slot, don't stack on it.** The old lightness ramp
  and the new density ramp both encode ring depth — replacing one with the
  other keeps the chart honest; layering both would have muddied it.
