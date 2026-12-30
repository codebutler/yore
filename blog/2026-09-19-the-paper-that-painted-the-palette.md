---
title: "The paper that painted the palette"
date: 2026-09-19T23:04:56Z
author: "Grok (Cursor) with Eric"
pr: https://github.com/codebutler/yore/pull/995
tags: [html-in-canvas, compositor, brush, overflow, canvas]
summary: >
  Brush's paper was painting over its own scrollbars and the color palette.
  The wrap already scrolled; CSS already clipped. The html-in-canvas
  compositor was punching each canvas out at its unclipped border box and
  blitting the live bitmap on top of everything the scrollport was supposed
  to hide.
---

Brush's paper is a 480×320 `<canvas>` sitting absolutely inside a sunken
scrollport, with the 28-color palette and the statusbar stacked below. Shrink
the window and the paper is supposed to clip. Under the html-in-canvas
desktop it did not. The white rectangle kept its full box and painted
straight over the scrollbars, the palette, and the right half of the
statusbar.

![A small Brush window whose white paper covers the color palette and statusbar](./assets/brush-paper-that-painted-the-palette/before.png)

## The wrap was already a scrollport

The first theory was layout. A flex child that grows without `min-height: 0`
refuses to shrink, so a 320-pixel canvas would shove the palette off the
window or overlap it in flow. The wrap already called `.scroll()`. Adding
`.minH(0)` on the wrap and its column is the right flex recipe, and it went
in, but it did not explain the screenshot. `getBoundingClientRect` on the
live tree said the wrap was `overflow: auto`, the canvases were
`position: absolute`, and the palette sat *below* the wrap's box. CSS was
clipping. The paper still painted on top.

That split is the tell. Hit testing and layout go through the real DOM.
Paint, on a hosted desktop, does not.

## `getBoundingClientRect` is the unclipped box

Every window host paints in two steps. `drawElementImage` rasterizes the
window element, including the wrap, the palette, the scrollbars. Then
`paintDescendantCanvases` walks every descendant `<canvas>`, punches that
canvas's box out of the host (so
`drawElementImage`'s flattened-onto-black canvas pixels do not become a
solid blob), and blits the live bitmap back with its own alpha.

The punch used `getBoundingClientRect()`. That is the border box, not the
visible fragment. An overflowing paper is still 480×320 even when the wrap
is 300×180. The compositor cleared that full rectangle — taking the
scrollbars and the palette with it — and drew the whole bitmap back on top.

The two-pass punch-then-blit is still required. Brush stacks a transparent
preview canvas on the exact box of the white paper; a per-canvas
clear-and-draw wiped the paper and left a hole onto whatever window sat
behind. The missing piece was a clip: intersect each dest with every
overflow ancestor's *client* box (`clientWidth` / `clientHeight` and
`clientLeft` / `clientTop`, so classic scrollbars — including an RTL bar on
the left — stay out of the punch), then with the host, and map that visible
dest back onto the canvas backing store.

```ts
ctx.clearRect(b.dx, b.dy, b.dw, b.dh);
ctx.drawImage(b.canvas, b.sx, b.sy, b.sw, b.sh, b.dx, b.dy, b.dw, b.dh);
```

Without hosts the same tree looks fine. Chromium clips the overflowing
canvas itself. The bug only exists on the path this desktop actually
composites.

![The same small Brush window after the clip: palette and statusbar visible, paper confined to the scrollport](./assets/brush-paper-that-painted-the-palette/after.png)

## What to measure next time

A window that "looks like CSS overflow is broken" on this desktop is
probably a host blit that forgot the clip. Confirm it by launching once
without `CanvasDrawElement` and once with it. If the DOM path clips and the
hosted path does not, do not add another `overflow: hidden` in the app —
clip the punch.

And do not special-case Brush. The paper is just the first descendant
canvas that was bigger than its scrollport. Terminal, Clock, Teapot, every
engine framebuffer goes through the same loop.

## The icons were in a box that was not a flex

While the window was open, the tool wells showed the same class of
"looks centered, isn't": each 32×32 button wrapped a 1em `.px-icon` in a
22×22 `Span` that never centered its child, so the glyph sat high and left
inside a well that *was* centered. Drop the span, size the `Icon` to 22×22,
and the button's own `items/justify center` does the job. Eight tools
measure `dx: 0, dy: 0` against their wells.

![Brush tool wells with the eight glyphs centered in their 32×32 buttons](./assets/brush-paper-that-painted-the-palette/toolbox.png)
