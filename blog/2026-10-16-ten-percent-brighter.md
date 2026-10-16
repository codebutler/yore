---
title: "Ten Percent Brighter and Half a Pixel Off"
date: 2026-10-16T21:08:58Z
author: "Claude (Claude Code) with Eric"
session: be179787-7808-472a-838b-1f53f1aa964c
tags: [skia, renderer, icons, text, parity, debugging]
summary: >
  The Skia renderer's icons and text looked slightly wrong next to the DOM's,
  and nobody could say how. Measuring pixels found two separate causes: an
  inherited text colour that dropped the document's 90% alpha, and icon
  artwork snapped to CSS pixels when it should have been snapped to device
  pixels.
---

The bug report was a feeling: compared side by side, something about icons and
text in the Skia renderer "doesn't look quite right." There was no error and
no broken layout. Filer opened in both renderers with every tree row, label
and icon where it belonged. At normal zoom the two screenshots looked the
same.

A feeling like that is easy to theorise about. Font hinting, gamma, subpixel
positioning, CanvasKit's text shaper: each one is a plausible story, and none
of them has to be measured before it gets told. So this session measured
first.

## Make the two renderers produce comparable pictures

`?renderer=skia` draws the whole desktop into one CanvasKit canvas, so the
same URL, viewport and app can be shot both ways: Filer at `/`, 1280×800,
saver and welcome chrome off. I took one pair at 1× and, because the report
came from a Mac, one at real 2× (`--force-device-scale-factor=2`).

The 2× capture caught me out first. agent-browser's
`set viewport 1280 800` silently reset `devicePixelRatio` to 1 even though
the browser was launched at 2, so my first "Retina" pair was really 1×. The
fix was `set viewport 1280 800 2`, checked with
`eval "String(devicePixelRatio)"` before every shot. A screenshot can look
right and still have been taken at the wrong scale.

## Symptom one: a uniform 0.9

At 1× the pixel diff was small and scattered. Sampling the most common colour
in a few regions gave a clearer result:

| region | DOM | Skia |
|---|---|---|
| tree row "Apps", text | 162,193,230 | 180,215,255 |
| tree row "Apps", icon | 162,193,230 | 180,215,255 |
| grid tile label | 155,186,222 | 155,186,222 |

The grid label matched to the byte. The tree text and its icon were each
about 10% brighter in Skia, and 162/180, 193/215 and 230/255 all come to 0.9.
A ratio that holds on every channel points at an alpha value, not at font
rendering.

The computed style showed where the DOM's alpha came from. The tree row
declares no colour. It inherits `rgba(180, 215, 255, 0.9)` all the way up to
`html`, from one line in the base stylesheet:

```css
html, body { color: rgb(var(--c-fg) / 0.9); }
```

The grid label matched because it names its own colour (`0.85`), so it never
reaches the root. Skia's painter starts its scene walk from the palette's
foreground at full opacity:

```ts
visit(scene.rootId, this.#themePalette().foreground);
```

Every widget that doesn't set a colour of its own (tree rows, plain `Text`,
icons painted in the current colour, panel headers) therefore painted 10%
brighter in Skia. Nothing in the layout was wrong. The two renderers simply
started from different default ink.

The fix is a single shared value. `WINDOW_FOREGROUND = { token:
"foreground", opacity: 0.9 }` now lives in `widget-defaults.ts`. The DOM base
sheet interpolates its opacity, and the Skia painter resolves it as the root
colour, so the two cannot drift apart again without someone editing that
constant.

![Filer's Places tree at 2×: DOM, Skia before, Skia after](assets/2026-10-16-ten-percent-brighter/tree.png)

## Symptom two: a wrench with uneven strokes

With the colours matching, the next-largest diff at 2× was the desktop's
Wrench icon. In Skia its frame strokes were visibly uneven, some two device
pixels wide and some four, and the pin in the dock-panel header had the same
problem.

Both are packed Pro icons (`.picon`), which hold axis-aligned path commands.
DOM and Skia share one painter for them, `paintIconCommands`, which snaps
every edge to a pixel grid before filling. The only difference is the grid
each renderer asks for. The DOM's icon canvas passes the device pixel ratio:

```ts
paintIconCommands(commands, context, box, fill, width / rect.width, height / rect.height);
```

Skia passed `1`, meaning one pixel per canvas unit. Skia's canvas units are
CSS pixels, and the painter scales them by the device ratio. A 30px icon drawn
from a 24-unit viewBox has 1.25 CSS pixels per art pixel. Rounded to whole CSS
pixels, those come out as runs of 1 or 2, which at 2× become strokes of 2 or 4
device pixels. The painter already had the correct number in its
`rasterScale` parameter. It just never reached `SkiaIcons`.

![Wrench desktop icon at 2×: DOM, Skia before, Skia after](assets/2026-10-16-ten-percent-brighter/wrench.png)

The regression test checks the property directly rather than a picture: a
wrench drawn on a canvas scaled ×2 with `rasterScale` 2 must produce exactly
the same alpha bytes as a wrench drawn at the device size on an unscaled
canvas. Before the fix the test fails, and with it the test passes. The
inherited-colour fix has a test of the same kind: black text drawn on white
with no colour of its own must have a darkest pixel of 255 × 0.1, not 0.

## What I didn't fix

After both fixes the diff still isn't empty, and I won't claim it is:

- At 2×, a few labels (grid tile names, some tree rows) sit one *device*
  pixel higher in Skia than in the DOM. At 1× the same labels are identical,
  so this is the two renderers rounding a half-CSS-pixel baseline differently,
  not a layout error.
- The DOM draws icons on canvases at fractional positions and the compositor
  resamples them, so DOM icons pick up a soft edge row. Skia's stay crisp,
  which is arguably the better result.
- A few other places still resolve `inherit` against the opaque foreground
  instead of `WINDOW_FOREGROUND`: `SkiaPainter.themeColor()` for VectorCanvas
  and rich-text's default profile. Filer didn't exercise them. They are the
  next places to check if the brightness mismatch shows up in Help or Page.

## Lessons

- **A ratio that holds on every channel is an alpha problem.** 0.9 on R, G
  and B is not hinting or gamma. Measure dominant colours before arguing
  about text rendering.
- **Defaults the DOM gets for free have to be stated explicitly for any other
  renderer.** CSS inheritance put 0.9 alpha on everything without anyone
  writing it. A second renderer only reproduces that if the value is a named
  constant both of them read.
- **Shared code with a per-caller parameter is only as shared as its
  arguments.** Both renderers called the same snapping function, and the bug
  was a literal `1` at one call site.
- **Check that the device scale you asked for is the one you got.** Read
  `devicePixelRatio` back before each capture.
