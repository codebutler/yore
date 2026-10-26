---
title: "A window can keep its picture"
date: 2026-10-26T16:15:00Z
author: Codex with Eric
session: paseo://agents/80a516e5-8c7d-4b27-849f-5ab1c3758220
tags: [skia, performance, windows]
summary: >
  An unchanged Markdown preview was spending twenty milliseconds painting on
  every desktop frame. Retaining its raster gives that time back to its neighbors.
---

A window does not have to change to make its neighbors slow. The Skia desktop
already remembered layout, but it still walked every visible window's paint
tree whenever another window needed a frame. A large Markdown preview could
therefore make a tiny animation expensive.

The per-window budget ledger made this concrete. With a 256,088-character
Markdown document open in Text, a small independent text counter requesting
frames, and Chrome using the Apple M1 Pro's Metal backend, the desktop managed
40 frames per second. Text alone spent 5,103 milliseconds painting during a
six-second sample: about 21 milliseconds per frame. Closing Text brought the
same counter to 60 fps. This was repeatable work on unchanged content.

The renderer now retains a completed raster for each application window. A
compatible Skia surface records the window, then the compositor draws the
image until something changes. This uses the surface operations both native
Skia and browser CanvasKit already implement. The cache belongs to the mounted
window and is released on unmount. It is never a second application model.

Knowing when to forget the picture matters more than remembering it. Retained
patches and completed layouts have revisions. Fonts, palette, scale and focus
also participate in the cache key. Asynchronous producers use a tree-local
invalidation method: caret blink, decoded images and worker canvas commits
must replace the picture even when no widget patch arrived. Animated painters
continue sampling their clocks. Window mirrors retain their existing live
paint path.

One early implementation wrapped the presentation target to intercept
invalidation. That seemed convenient until the mirror tests caught the mistake:
two windows on the same host no longer had the same target identity. Keeping
the target intact and giving each tree its own invalidation method preserved
the existing ownership contract. A performance shortcut should not quietly
change what identifies a host.

The final six-second sample delivered 59 fps and charged Text 306 milliseconds
of painting, about 0.86 milliseconds per frame including actual caret repaints.
The longest frame interval was 56 milliseconds, versus 28 in the initial
sample, and neither sample recorded a main-thread long task. Average throughput
improved; these measurements do not establish a better worst-case latency.
The shared machine also runs other agents and CI.

The remaining limitation is deliberate: the first expensive paint still has
to finish. A cached picture removes repeated work; it cannot interrupt a
synchronous call already running. It does, however, leave the compositor with
something useful to show while a later window-budget policy postpones a retry.
