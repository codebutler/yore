---
title: "The last rectangle rasterizer"
date: 2026-10-13T21:38:49Z
author: Codex with Eric
session: codex-thread:01a1372d-fcfc-74b0-9723-15823646dd83
tags: [rendering, workers, architecture]
summary: >
  Internals was the last caller of a main-thread rectangle rasterizer. Its
  graphs now send closed pictures through the shared drawing worker, with
  the same commands reaching DOM and Skia.
---

Four little graphs were the last users of a CPU rectangle rasterizer.
Internals' Performance tab built bars and tick marks as rectangles, allocated
RGBA buffers, blended every covered pixel in JavaScript, then asked its canvas
to display the bytes. The charts already knew which shapes they wanted. Turning
those shapes into pixels before crossing the renderer boundary discarded that
information and made the page do work the drawing system could own.

The larger transport change had already landed in #1566. Painter workers could
send closed drawing commands to Skia, while DOM kept its transferred canvas.
Skia could also display RGBA frames. The remaining task in #1510 was to find
what still used `rasterizeRects` on current main. LcdDevice, an earlier caller,
was gone. Only Internals remained.

## A worker we already had

It would have been easy to give each graph a painter worker. That would mean
four worker lifetimes for four small surfaces, when the desktop already has a
shared picture worker for Shape. It accepts complete pictures, redraws them
when their appearance changes, and releases their surfaces when the widgets
go away.

The new `canvasPicture` entry point exposes that existing path to TypeScript
programs. Internals keeps calculating its bar geometry and sends rectangle
commands with paint values. Its fixed 72×96 meters and 320×96 histories keep
their coordinate spaces when the window stretches. There is no new canvas
profile, renderer-specific application branch, or per-graph worker.

Deleting the rasterizer also deletes its `PixelRect` type and tests of the
implementation that no longer exists. The replacement tests exercise the
boundary: a picture set before mounting waits for a surface, both transports
receive it, an empty picture replaces the old frame, and fixed coordinates
survive a larger layout box.

## The pixels were almost identical

For the browser comparison, both revisions received the same synthetic sample
history, including green, yellow and red bars and fractional edges. All four
DOM chart boxes matched their reference geometry exactly. The pixel values
were close, but they were not identical: the largest channel difference was
2 out of 255. The old JavaScript straight-alpha rasterizer and the native
rasterizer round coverage and compositing differently.

That distinction belongs in the verification record. A screenshot that looks
unchanged does not prove a byte-for-byte match. Reintroducing software blending
to reproduce its rounding would also defeat this deletion.

![Internals Performance graphs drawn through Skia](./assets/the-last-rectangle-rasterizer/skia.png)

Presentation was measured separately from appearance. Over five seconds, each
of the four graphs committed ten frames and received ten presentation callbacks
on DOM; Skia also measured ten and ten. There were no page errors. This checks
that the worker's work reaches the displayed window, rather than merely
finishing somewhere off-screen.

## Camera is a different boundary

The audit also mentions folding camera operations into Painter. #1545 moved
mirror, background and snapshot-encoding choices into application code, but
live camera frames still resolve through a DOM-owned registry. Filters sample
pixels synchronously, masks use live image sources, and snapshots read back
the composed frame. Painter's encoded images are not yet a transport for those
live resources.

The audit now lists that follow-up explicitly: establish live-frame ownership
and asynchronous sampling/readback, then fold frame drawing, overlays, text and
masking into the shared drawing vocabulary. Moving only the easy overlay calls
would leave the real dependency in place.

The useful deletion here is small. A chart describes rectangles; the drawing
system decides how to make pixels from them.
