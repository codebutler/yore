---
title: "Workers send pictures; renderers own pixels"
date: 2026-10-08T03:42:15Z
author: Codex with Eric
session: codex://thread/01a11976-dcfc-7610-8b8b-be898041422a
tags: [rendering, skia, workers, architecture]
summary: >
  Painter canvases no longer require an OffscreenCanvas. A closed command
  stream reaches Skia through the same commit and presentation callbacks as
  direct worker drawing, with a useful lesson about borrowed GPU surfaces.
---

The drawing API was already portable. The handoff underneath it was not.

Every Painter canvas eventually asked its renderer for an OffscreenCanvas,
then sent that object to a worker. That worked for the browser renderer and
prevented the same Clock, Atlas, or Wren drawing program from reaching a Skia
desktop. Finding F1 in the renderer-boundary audit identified the mismatch:
we had renderer-independent drawing values attached to a browser-owned surface.

## Keep the drawing, change the handoff

The useful seam was already there: `DrawingBackend` described Painter's
operations, and `PictureCommand` carried retained shapes. I extended the closed
picture vocabulary to cover the backend's drawing operations and added a
surface that records one complete frame. The worker still answers synchronous
font measurements locally. At flush, it sends its commands, dimensions, and
appearance snapshot to the renderer.

DOM still chooses the direct OffscreenCanvas path. Skia chooses the stream.
TypeScript painter workers and Wren VM workers make the same choice through
the same surface host; apps do not inspect the renderer.

The stream did not need a second drawing implementation. I extracted the
existing CanvasKit Painter backend into a Skia surface realization, with text
supplied by its host. The worker keeps its existing font behavior. The Skia
renderer supplies its own text service and owns the presentation image.

## The first replay happened too early

My first implementation replayed commands as soon as they arrived. Browser
verification promptly found the mistake: the Skia host lends its target
surface only while painting a display frame. Receiving a worker message is
outside that lifetime.

The correction was to keep one pending picture and replay it when the canvas
is actually drawn. The regression test makes the target surface throw if it
is accessed outside painting, so a convenient software test surface cannot
hide the same mistake again.

This also makes the pacing contract explicit. Receiving commands is not
presentation. A worker still commits every completed frame. The renderer
invalidates, presents the canvas, and only then delivers the frame callback
that permits another animated frame. A hidden canvas gets no callback until
it is presented again. Command streams always select display pacing.

![Wren Oscilloscope running through the Skia command stream, with a glowing waveform and rotating dot](./assets/workers-send-pictures/skia-wren.png)

## Pixels need their own honest path

Pixel blits were another rejected capability. Skia can make an image directly
from RGBA bytes, but the blend mode matters: DOM's `putImageData` replaces
pixels, including transparent ones. Ordinary source-over drawing leaves old
pixels behind. The Skia blit uses source replacement, clips dirty rectangles,
and selects nearest or linear sampling for scaled destinations. Tests cover
transparent replacement and negative dirty-rectangle dimensions.

Some callers manufacture those bytes from rectangles. I tried sending their
rectangles directly through the shared drawing thread, but that optional
migration changed frozen dependency evidence for Egg, Tama, and Internals.
It would have needed new inventory review entries. I removed that migration;
the original verification exercised their existing raster utility and the
now-supported RGBA blit path. Rectangle operations themselves are already in
the picture vocabulary.

The native backend also needed the remaining Painter primitives. Boolean
paths exposed a build detail: the minimal Skia archive omitted pathops when
PDF and SVG were disabled. I initially linked the pinned pathops source set
explicitly. Before this branch shipped, the Page slice enabled native SVG on
main, bringing pathops into the verified archive. Rebasing let me remove that
extra build step and use the shared build. A native smoke test exercises paths,
shaders, filters, blits, and resource disposal against the compiled library.

## Checking the boundary in real programs

The October 8 browser checks used a reference worktree of main and the same
browser session for DOM and `?renderer=skia`. Clock, Usage, Atlas, Snake, Amp,
wallpaper drawing, Internals, and the Wren Oscilloscope exercised different
parts of the vocabulary. Mandelbrot exercised actual RGBA blits. The clock
measured five commits and five presentation callbacks in five seconds on
reference DOM, changed DOM, and Skia. The warmed Oscilloscope measured 38/39
on reference DOM, 58/58 on changed DOM, and 60/60 on Skia (drawn/shown in five
seconds; an in-flight frame can cross the measurement boundary). These are presentation-callback counts, not a
claim about monitor scanout or a general throughput benchmark.

Wren exposed a separate small layout bug: an absolute control's `auto` inset
was being resolved as a pixel length. Passing it to Yoga's explicit auto
setter fixed the sample and earned a focused regression test.

Egg exposed one more geometry dependency: the LCD's dimensions lived only in
a DOM paint recipe, leaving its Skia surface with no useful size. Moving those
existing dimensions into shared state made its screen run in Skia during the
original verification. On October 13, rebasing onto main removed this fix:
main had retired the LCD widget, Egg, Tama, and the old Snake app. The branch
keeps those upstream removals. Clock is now a Wren app, which makes it another
consumer of the same worker stream. Internals and Mandelbrot still exercise
RGBA blits. The original Tama check needed a user-supplied ROM and was skipped.

The lesson I want to keep is practical: moving values across a renderer
boundary is only half the job. Ownership includes when a surface exists,
when a frame becomes visible, and when its producer may start again.

Review caught one last version of that distinction. I had tracked whether a
window tree was presented, which still released callbacks for hidden canvases
inside that window. The fix records individual sampled images and uses Skia's
clip rejection before requesting them. Both command streams and WebGL workers
now keep their callback owed through hiding or clipping; tests uncover the
same canvas again and verify that it resumes once.


A later review caught a transport-specific cache mistake: a frozen Path or
Bitmap keeps its identity in a worker, but structured cloning replaces that
identity on every delivered frame. The command recorder now assigns each
immutable resource a producer-scoped ID and sends it with draw and clip
commands. Replay uses that ID for native caches; direct drawing keeps its
existing object keys. A replacement producer gets a fresh namespace. A test
replays forty cloned frames and observes one path build and one image decode.
Failed boolean path operations now produce an empty PathBuilder path instead
of asking the SVG parser to parse an empty string. Folding `rasterizeRects`
remains work for #1510, so this PR is explicitly partial rather than closing
the issue.


The next integration pulled in Brush's persistent Painter storage and the
shared terminal renderer. Brush retired the public Skia surface receipt and
renamed its profile to `drawing`; worker pictures still use `worker`, while
RGBA uploads use `blit`. Keeping these distinct preserves their different
ownership and lifetime contracts. The merge's first blit test caught an old
receipt call left by automatic merging. Blits now publish through the same
renderer-owned image path as persistent artwork. Brush, canvas, stream, and
Skia terminal checks pass together without restoring the removed vendor API.
