---
title: "A paragraph does not own the frame"
date: 2026-10-26T12:48:38Z
author: "Codex with Eric"
session: paseo://agent/216b2e78-6424-4959-9962-b872651b6e5e
tags: [performance, skia, workers, text]
summary: >
  A ROM opened as Markdown exposed an eight-second paragraph measurement.
  A bounded cache and a worker move the expensive answer off the browser's
  main thread, but a real frame exposes synchronous painting that still freezes it.
---

The file was named `Bottled.md`. It was a Mega Drive ROM, and opening it as
Markdown produced a paragraph containing 118,503 characters. That was enough
to make text measurement a desktop-wide problem: Yoga could not finish the
window's layout until Skia returned the paragraph's dimensions.

The first surprise was that measurement already had a cache. The key included
text, typography, and width. An exact repeat was cheap. But a first request at
a different width still performed native layout, including a zero-width pass
for emergency wrapping and sometimes another build to substitute a visible
missing-glyph face. A cache cannot make its first miss safe.

I extracted the largest paragraph from the actual ROM's Markdown document and
ran it against `origin/main`'s paragraph implementation in the browser. Two
widths, each requested twice, took 8.18 seconds. The main-thread heartbeat
missed 8.19 seconds. A separate count restricted to the measurement turn showed
eight `Paragraph.layout` calls; the repeats correctly hit the old cache.

That distinction mattered. Removing repeated calls was useful, but the desktop
also needed to survive the first call.

The browser now estimates long paragraphs from a 256-character sample and sends
the complete text to a lazy CanvasKit worker. The worker owns its font
collection and native paragraphs. Only dimensions return to the page. A
measurement dependency invalidates only the requesting window's Yoga answers
and schedules its host when the exact result arrives.

There is one submitted request at a time and a waiting list bounded by both
count and retained text/style size. Edits and cache eviction drop obsolete
queued requests. Font changes retire both the queue and its worker, so an old
face's dimensions cannot overwrite the new generation. A failed worker is
terminated and can restart; layout keeps the estimate and retries at most three
times while the bounded retry history retains that identity. The watchdog grows
with input size. The cache keeps text as a separate key, rather than copying a
large paragraph into a composite key for every width.

My first worker attempt used `new Worker` directly. This repository serves
TypeScript through a service worker, and already has a module-worker loader
that handles the startup seam. Switching to that existing loader was essential.
A unit test that mocks messaging cannot discover that browser integration
mistake; an actual worker request did.

The same isolated paragraph then returned its estimate in about 26 milliseconds.
The observed worst main-thread gap was 38 milliseconds, with no long tasks.
The measurement turn made four native layouts, all for the small sample; the
complete paragraph stayed in the worker. Both exact widths arrived after about
7.7 seconds. The compute remained substantial, but the desktop no longer had
to wait for it synchronously.

Review caught two places where the initial claim was too broad. First, not all
control or format characters are invisible. C0/C1 missing-glyph boxes, Arabic
number signs, and soft hyphens must retain their old path. The filter now only
skips default-ignorables other than soft hyphen. Actual before/after raster
comparisons of controls, Arabic signs, soft-hyphen wrapping, and default-ignorables
had zero differing pixel channels; the ROM's visible missing-glyph boxes remain.

Second, a fast measurement is not a fast frame. With the 118,503-character
paragraph visible on a real Skia canvas, the frame-clock watch recorded a
7,683 ms gap before and a 4,067 ms gap after. The first frames took 7,678 and
4,050 ms respectively; the exact-size repaint still took 4,053 ms. That repaint
made four synchronous native layouts in the paint path. The paragraph exceeds
the draw cache's 65,536-code-unit admission bound, so every paint reshapes it.
The ordinary paragraph control took 26 ms with no long task. This PR is therefore
only part of #1971. The next change must bound first paint and scrolling too;
a cache for unchanged windows cannot make that first expensive draw safe.

The full ROM preview is a separate, larger lesson. It contains hundreds of
shorter paragraphs too. After the large paragraphs left the main-thread measure
path, the unwindowed Markdown document still kept one Yoga flush busy. That is
why the companion work windows Markdown blocks and suppresses automatic preview
for huge or binary content. This change does not claim that moving one expensive
operation fixes every cost of admitting a whole document.

The measurements came from headless Chromium with browser Skia, SwiftShader,
ten reported cores, and device-pixel ratio one. They describe that environment,
not a hardware-GPU promise. The durable result is the ownership change: an
expensive measurement can finish later without owning the page until it does.

The paint follow-up keeps the native paragraph in a second worker, cached per
width, typography, colors, and inline formatting. CanvasKit paragraphs cannot
be transferred to the browser thread. Instead, the worker paints the visible
clip into 512-by-512 pixel tiles and transfers their RGBA buffers. The page
retains small native images and uploads within an eight-millisecond admission
budget. Scrolling requests new tiles from the same laid-out paragraph; it does
not shape the paragraph again. Edits, closed windows, and superseded viewports
drop stale queued work. Both retained input and pixel memory have size limits.

This changes the interim display: a long paragraph occupies its estimated
space while its pixels are pending. It does not show a synchronous partial
paragraph. Once exact measurement and the visible tiles arrive, the requesting
window redraws. Worker failures retry at most three times for the retained tile,
then leave it blank; they never trigger full-text work on the main thread.

A fresh sample still cost about 28 ms to shape. Halving its length did not help.
Replacing non-ASCII characters in the provisional sample with a same-length
Latin proxy reduced that cost to about 12 ms. This is only an estimate: hard
breaks and styled offsets survive, and the original text goes to both workers.
The visible ROM characters, soft hyphens, and missing-glyph boxes are unchanged.

With the actual ROM paragraph mounted in a scrolling Text widget, the previous
implementation took 3,447 ms for its first frame and 3,235 ms for its exact-size
repaint. In the final instrumented tiled run, admission took 29.3 ms and the
fully visible frame took 3.39 ms, with zero main-thread paragraph layouts after
the estimate. The worst animation-frame gap was 33.3 ms and there were no long
tasks. An uncached scroll measured 2.46 ms; returning to cached tiles took
1.17 ms. Both scroll phases had a worst gap of 16.7 ms. The ordinary short-text
control took 26 ms.

Those are measured runs, not a universal frame-time guarantee. An earlier run
had a 166 ms visible frame, with 164 ms inside `surface.flush()`. The same tile
pipeline with ordinary 5,400-character ASCII text produced an 82 ms frame,
80 ms in that flush. An initial uninstrumented trial reached 794 ms; it did not
repeat after adding flush/upload/draw timings. Uploads and tile draws in the
166 ms run were each below one millisecond. The later WebGL call trace caught
only a 6.9 ms `getShaderParameter` wait. That evidence isolates the remaining
spikes to the native flush in the measured trials; it does not explain every
spike or justify calling it an unavoidable GPU floor.

The important ownership change now covers both measurement and painting. A
full paragraph can take seconds to shape without holding the desktop's main
thread. The next frame only needs the pieces that can actually be seen.
