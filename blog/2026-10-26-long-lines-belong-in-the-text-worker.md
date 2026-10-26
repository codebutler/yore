---
title: "A hundred thousand characters behind one caret"
date: 2026-10-26T21:26:00Z
author: "Codex with Eric"
tags: [performance, skia, editing, workers]
summary: >
  Long plain-text editor lines now keep their native paragraphs in the existing
  text worker. Exact geometry comes back on demand, while clipped tiles keep
  painting and the desktop stays responsive.
---

A caret at the beginning of a file looks cheap. In the browser's Skia editor,
asking where that caret belonged could shape the entire paragraph. A file
containing one hundred thousand characters on one line therefore made its
first caret query pay for every character.

Vertical virtualization did not solve this. There was only one visible line.
The existing editor paragraph cache was doing its job: it shaped only the
block that intersected the viewport. That block happened to contain the whole
file.

The first measurement in this session was a 58 ms first draw, with a 59 ms
animation-frame gap and one long task. Repeated runs after warmup took 20–27 ms.
The one-thousand-character control stayed below a frame interval. These were
HeadlessChrome measurements on the shared ten-core Mac, DPR 1, in a Skia
desktop using SwiftShader. The isolated editor probe uses a CanvasKit CPU
surface so the draw cost is easy to separate from desktop composition.

## The worker already existed

The renderer already had a CanvasKit worker for measurement and raster tiles.
Adding another worker would have duplicated fonts, native allocations, and
failure handling. Instead, the existing worker now retains an editing
paragraph alongside its ordinary paint paragraphs.

The interesting part was preserving the editor's geometry contract. Selection,
bidirectional caret affinity, grapheme hit testing, and IME decoration must
agree with the actual shaped text. Guessing advances from a few characters
would make the fast path subtly wrong.

The main-thread owner now caches exact geometry answers. A missing answer
starts a request and yields to the editor's existing input queue. When the
answer arrives, the operation retries against the same document. Paragraph
replacement cancels publication from the old generation. The cache retains at
most 512 answers; the worker's existing layout budget and the tile cache's
pixel budget still apply.

Short paragraphs keep their synchronous path. Long browser editor blocks use
the worker; native Skia keeps its existing asynchronous paragraph builder.
Rich-document callers retain their eagerly queryable layout contract rather
than accidentally inheriting an exception-based geometry protocol.

## A rectangle is not a completed render

The first live screenshot exposed a separate mistake in the new path. The code
editor eventually painted, but idle input fields stayed blank. The tile
requests completed; their notifications were not invalidating the owning
editor. A repaint could rescue the code editor, which made a partial render
look more convincing than it deserved.

Connecting tile completion directly to the owning editor's invalidation
callback fixed it. The final screenshot checks all four widgets: CodeEditor,
Input, SearchField, and TextArea. The before-and-after captures use the same
fixture, with the reference on the original revision. Moving to the end of the
100K line and extending the selection also exercises horizontal scrolling.

The huge-input gate found another lifetime edge: it intentionally never answers
worker requests, and its synchronous cleanup could no longer retire an editor
with an admitted layout. Requests now have per-owner cancellation. Aborting a
request releases its promise and timeout without terminating the shared worker;
late replies are ignored. Cleanup awaits retirement outside the measured
render phase. A shape's build generation and its retained geometry owner have
separate lifetimes, so cancelling an old build does not poison an unchanged
paragraph reused by the next document generation.

## The result has two clocks

After the change, repeated first draws spent 4–6 ms on the main thread. The
worst frame gap was about 18 ms, the same as the normal-file control, and there
were no long tasks. Exact initial geometry became available after 73–101 ms,
including worker startup. That is a longer wait for the paragraph, with the
desktop free to keep running during it. Caret moves took 1.0–1.5 ms and scrolling
0.4–0.7 ms in the same probe.

The tests compare worker geometry and clipped pixels with direct CanvasKit
output, including mixed-direction text and composed graphemes. An integration
test refuses any main-thread text submission over 32,768 code units, then
exercises selection, composition, replacement, find, and queued pointer hits
on a 100K-character line. The targeted importer sweep also covers the native
editing path. The complete 308-case huge-input gate also passes locally with
all four editor shaping exemptions removed.

The useful distinction is between owning a whole paragraph and blocking the
whole desktop on it. Exact shaping can still own the paragraph. The desktop
only needs the answers and pixels relevant to the operation in progress.
