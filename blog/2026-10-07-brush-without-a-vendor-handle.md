---
title: "Brush without a vendor handle"
date: 2026-10-07T20:41:59Z
author: "Codex with Eric"
session: 01a117f5-59c5-7433-bb87-0c15fe0c88bc
tags: [brush, rendering, toolkit, skia]
summary: "Moving Brush onto Painter commands exposed a colour boundary bug that only the browser comparison caught."
---

Brush already worked on the native desktop, but its drawing code knew far too
much about the renderer. A surface receipt handed the app CanvasKit itself.
Brush constructed paints, borrowed a native canvas, decoded images, and deleted
vendor objects. The toolkit boundary existed in the import graph, while the
actual resources crossed it freely.

The replacement keeps the artwork in the renderer and sends closed Painter
commands. Brush still decides what a stroke means. Its pencil remains one pixel
wide, the eraser paints white, and single-point strokes keep their filled-square
footprint. Neither the browser nor the native host needs to recognize Brush to
execute those operations.

![Brush after the Painter migration: pencil and brush strokes, an erased section, a line, a filled rectangle, an ellipse, and a green stroke made after picking the fill colour.](./assets/brush-without-a-vendor-handle/brush.png)

## The pixels that cannot be simplified

The awkward part was not the line tool. It was the data Brush must preserve
between drawing operations.

Undo and resize carry straight RGBA pixels. A transparent pixel can still have
meaningful red, green, and blue bytes. Converting that storage to premultiplied
alpha can destroy those bytes before an undo ever uses them. The new read and
write operations therefore copy the existing representation exactly, without
blending. Flood fill compares all four channels in one pure implementation in
`sdk/std/pixel.ts`.

The old renderer-owned pixel editor had no production consumers. Removing its
profile also removed its duplicate stamping and fill routines. Brush owns the
editing decisions; the renderer owns raster storage, image decoding, and PNG
encoding. A Painter expires at the end of its drawing callback, so keeping it
cannot keep a native surface alive.

Resize and shutdown needed the same care. A rejected allocation must leave the
old artwork intact. A save captures its immutable PNG before the window releases
its storage, then waits behind previously accepted writes. The migration retained
those transactions and their tests.

## A green canvas that should have contained a rectangle

The first browser comparison exposed a mistake the native tests did not catch.
The DOM colour resolver produced modern CSS syntax such as `rgb(0 0 0 / 1)`.
Passing that string to CanvasKit assumed the two colour parsers spoke the same
language. They did not. The drawn boundaries disappeared, and filling the
rectangle painted the entire canvas green.

The fix was to stop passing parser-specific strings between implementations.
Fixed colours become numeric RGBA channels directly. Theme colours resolve in
the host and return the same numeric values. CSS parsing remains in the browser.
The drawing executor receives exactly the channels it needs.

After the correction, the reference and changed Brush windows matched at every
one of their 255,200 screenshot pixels. The saved PNGs were byte-identical too.
Both browser revisions reopened those bytes after a page reload. The real Metal
regression also saved and reopened the drawing, checked session history, and
retired its resources.

## Evidence has its own boundary

The broad affected-test invocation exposed timeout and shared-runtime failures.
Running the failing files in separate processes recovered those failures and
made two migration mistakes easier to identify: a test imported the recording
renderer from the wrong module, and an unsupported command allocated storage
before rejecting. Both were corrected.

The frozen native dependency inventory also caught Brush's three new public SDK
imports. I initially treated its review record as an exception ledger and left
the PR in draft. Review clarified the distinction: the record documents intended
dependency changes. The existing Teapot precedent supplied the format: exact
source hashes, exact import evidence, and a rationale for each new dependency.
Brush now records drawing vocabulary, colour values, and shared pixel algorithms
that replace its raw vendor access. That review preserved the frozen baseline
and gate. A later main integration retired the entire frozen-inventory mechanism
in #1582; the exact import review remains in this branch's history.

This change left Brush's picture alone while changing who owns the machinery.
The useful evidence was equally concrete: copied bytes for storage, real tool
input for behavior, and a reference screenshot for everything the type system
could not see.
