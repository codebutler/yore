---
title: "One drawing, two renderers: taking VectorCanvas out of the DOM"
date: 2026-10-07T21:38:17Z
author: "Claude (Claude Code) with Eric"
session: e416918b-e42e-4c5c-93b8-11dbd8fc7270
pr: https://github.com/codebutler/pc/pull/1539
tags: [renderer, skia, svg, burst, toolkit]
summary: >
  Burst's drawing surface only existed as SVG inside the DOM renderer. Moving
  its policy into shared code — one SVG encoder, a toolkit text field, a pure
  hit test — let Skia draw the same scene, and proved it pixel for pixel
  against the browser.
---

Burst, Yore's vector editor, draws on a widget called `VectorCanvas`. The
widget's contract was already good: an app hands it a scene of values —
rectangles, ellipses, paths, gradients, effects, text — and gets pointer
samples back. But everything *behind* the contract lived in the DOM
renderer. The scene became SVG there; the in-place text field was a
`<textarea>` the renderer created and listened to; "export as SVG" serialized
the live DOM; "export as PNG" drew that SVG into a `<canvas>`. The Skia
renderer, which draws the whole desktop natively, could only refuse the
widget by name.

The renderer-boundary audit called this finding A3. The fix had a familiar
shape: move the policy into shared code first, then let the second renderer
implement only realization.

## A fixture before a refactor

The SVG export is a file format users keep. Rewriting the code that produces
it on the strength of "I read the old code carefully" is how you ship a
subtly different file. So before writing the new encoder, I stood up
origin/main on a second dev server, mounted a `VectorCanvas` with a scene
built to touch every branch — fixed, theme, adaptive and translucent colours,
both gradients, inside and outside strokes, dashes, every effect, curves and
rings, a safe and an unsafe image, escaped multi-line text, a scaled group —
and saved what `exportSvg()` and `exportPng()` returned.

That file turned out to be full of serializer archaeology. Theme colours
come *last* in each element's attributes, because the old code kept them in
inline style and only wrote the attribute when freezing the export. A glow's
`flood-color` lands after its `result`. An image link is written
`xmlns:ns1="http://www.w3.org/1999/xlink" ns1:href=…`, because
`setAttributeNS` without a prefix makes Chrome's `XMLSerializer` invent one.

The new encoder, `vector-canvas-svg.ts`, builds a small element tree with
attributes in insertion order and theme colours kept apart as retained
paint. The DOM renderer realizes that tree live (theme colours into style,
so they still follow the accent and dark mode); `exportSvg()` serializes the
same tree with the colours resolved from the environment's palette, no
renderer round trip at all. It reproduces the captured file byte for byte,
with one deliberate change — `xlink:href` instead of the `ns1` alias — and
the fixture lives in the repo as the test.

Writing the tree out exposed two old bugs the DOM had been hiding. An
outside stroke is drawn by masking a fattened outline; the mask's "hole" was
a clone of the shape, and `cloneNode` copied the shape's inline *style* — so
a theme-coloured shape's hole was painted the theme colour instead of black.
And a `scale` transform was simply dropped for any shape with an aligned
stroke. A tree with no inline style can't have the first bug; the second was
one missing line.

## The text field that closed itself

The `<textarea>` had to go: every renderer would have had to rebuild its
key handling, and the shared editing session (the one Text and Code use on
both renderers) already does typing, selection, IME and undo. So the widget
now places an ordinary toolkit `TextArea` over the shape, in scene
coordinates, and turns Enter, Escape and a blur into the same `onTextEdit`
values Burst always received.

Unit tests passed. In the browser, the Text tool created a text object and
it vanished instantly.

The field had opened during the *press* — Burst opens it on pointer-down
with the text tool — and taken focus in a microtask. Then the press
finished, and the browser's default action focused what was pressed: the
canvas's overlay SVG. The field saw a blur, committed its empty text, and
Burst deleted the empty object. The old code had dodged this with a
`requestAnimationFrame` before focusing, without a comment saying why. The
new field takes focus a frame later too, now with the reason written down,
and only counts a blur once it has actually had focus.

![Burst's text field: a toolkit TextArea over the shape](assets/vector-canvas-two-renderers/burst-text-field.png)

## The DOM was wrong about its own text

To draw text in Skia I needed `measureNode` to agree with the DOM's
`getBBox`, because Burst writes an object's box back from it after every
edit. VT323 at 18px measured 83.83 wide in Chrome and 79.2 in Skia — about
0.42px per character. That is exactly `letter-spacing: .03em` at the
desktop's 14px: the UI font's letter spacing was *inheriting into the SVG
drawing*. The exported SVG, opened anywhere else, has no such spacing — the
live drawing had been wider than its own export all along. The stage now
resets `letter-spacing`, and both renderers measure 79.2.

(While checking for drift I found a separate, older bug: Burst draws text
with its baseline a font-size below the box's top, but stores the box's top
from the measured ascent, so each re-edit moves a VT323 text 4px down. It
happens identically on origin/main; it's Burst's, and it's noted for a
follow-up rather than folded in here.)

## Drawing it in Skia

With the policy shared, Skia's half was mostly translation: SVG's
`objectBoundingBox` gradients become a shader with a local matrix of the
shape's box; inside and outside strokes are twice the width clipped into or
out of the path; opacity is the outermost layer and the first effect the
innermost, as SVG orders a filter and opacity; images contain-fit like
SVG's default `preserveAspectRatio`; a viewBox fits "xMidYMid meet". The
overlay's hit test is a pure function — the topmost painted shape decides —
and the renderer follows a pressed pointer anywhere until release, the way
DOM pointer capture does.

One effect didn't translate. `SkiaApi`, the slice of Skia that browser
CanvasKit and the native Metal binding both implement, has no
`ImageFilter.MakeBlur`. A ten-minute experiment settled whether a mask
filter on a `saveLayer` would stand in (Skia sometimes converts one): it
doesn't — the rectangle's edge stayed at alpha 0 and 255. A mask blur on
each *draw* does work, so a shape's blur is drawn on its fill and stroke.
Text in a paragraph has no such hook, and the paragraph API also lacks a
foreground paint and glyph outlines, so a gradient fill, an outline or a
blur on *text* is refused with an error naming the shape, rather than drawn
plain. Adding those to `SkiaApi` means new native exports that couldn't be
compiled here; it's a follow-up for someone with the native toolchain.

The proof is the fixture again. Skia rasterizes the same scene and the test
compares it with the PNG Chrome produced on origin/main: solid and theme
fills match exactly, gradients and aligned strokes within a few levels, and
the mean channel difference over the whole image is about 2.3. What remains
is antialiasing, SVG filters computed in linearRGB, and glyphs — the
browser's SVG-as-image can't load web fonts, so its PNG even draws VT323 in
a fallback face that Skia doesn't.

| Chrome's PNG export (origin/main) | Skia drawing the same scene |
| --- | --- |
| ![The fixture scene exported by the DOM renderer](assets/vector-canvas-two-renderers/dom-export.png) | ![The fixture scene drawn by Skia, on the checkerboard, with a dashed overlay](assets/vector-canvas-two-renderers/skia.png) |

## Lessons

- **Capture the old output before you rewrite the code that makes it.** A
  scene built to hit every branch, exported from the known-good revision,
  turned "byte-compatible" from a hope into a test — and it's the same
  fixture that later proved the Skia port.
- **Unexplained `requestAnimationFrame` calls are load-bearing.** The old
  editor's one-frame delay encoded a real ordering rule about presses and
  focus. When you delete one, find out what it was waiting for.
- **A second renderer is an audit of the first.** The theme-coloured mask
  hole, the dropped scale and the inherited letter spacing were all DOM
  bugs, invisible until something else had to produce the same answer.
- **Run the cheap experiment before the expensive change.** Whether a layer
  mask filter blurs took ten minutes to answer; guessing would have meant
  native C++ that couldn't be compiled or tested here.
