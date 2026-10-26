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

The paint follow-up keeps native paragraphs, measurements, raster tiles, and
visible glyph geometry in one CanvasKit worker. CanvasKit paragraphs cannot be
transferred to the browser thread. Instead, the worker paints the visible clip
into 512-by-512 pixel tiles and transfers their RGBA buffers. When layout and
paint ask for the same width in one frame, measurement prepares the same native
paragraph that the tiles will use. There is no second heap or second full layout
for that case.

Review found a trap in the first tile cache: selecting text changed the tile
key. Until the replacement arrived, the paragraph disappeared. Hover and theme
changes could do the same. Selection now draws on the main thread from the
worker's visible glyph rectangles. Color hover uses that geometry too; theme
replacement keeps old pixels until new ones arrive. A font-changing hover still
needs worker layout, with the same stale-pixel protection. Pixel tests compare
selection and color hover against native paragraph painting.

The same rectangles answer caret offsets, links, and word lookup. This was
necessary: a real pointer click into the ROM took 4,052 ms on the measurement-only
baseline, then another 4,076 ms repainting. After the geometry change, the click
took 4.42 ms and its repaint took 1.10 ms. Drag selection took 1.20 ms with a
1.47 ms repaint. Neither interaction laid out a paragraph on the main thread;
the frame-clock gaps were 16.7 ms, with no long tasks.

Tiling starts above the existing 65,536-character draw-cache limit. The
5,400-character ordinary-text control stays on its previous path: 50.5 ms
before versus 39.5 ms after in the measured run, and about 1 ms for either
cached repaint. The new tile path preserves full device resolution and admits
at most 2 MiB of images per frame. Timing `MakeImage` was the wrong budget:
it creates a CPU image, while the GPU work occurs later in `surface.flush()`.

Both sides release obsolete work. Main-side eviction, edits, width changes,
and window closure send explicit drops for worker layouts. Retained input has
an eight-million-code-unit bound; the worker also budgets native layout at a
conservative 128 bytes per retained code unit, capped at 256 MiB. Pixel and
geometry retention on the page is separately capped. Queues drop stale viewport
requests and admit a bounded number of tiles at a time.

A broken worker keeps existing pixels. If it never produced a tile, the page
paints a bounded 256-character excerpt at the estimated viewport offset. This
is a degraded preview, not exact full-paragraph rendering. Three immediate
attempts are followed by a cooldown; successful work can also reopen retries.
Forcing startup failure in the browser left the excerpt visible, and restoring
the worker let the full paragraph return automatically. A recovered raster
also publishes exact dimensions after measurement retries have been exhausted.

A fresh estimate still cost about 28 ms to shape. Halving its sample length did
not help. Replacing non-ASCII characters in the provisional sample with a
same-length Latin proxy reduced that cost to about 12 ms. The original text
goes to the worker; visible ROM characters, soft hyphens, and missing-glyph
boxes are unchanged.

With the actual ROM paragraph mounted in a scrolling Text widget, the previous
implementation took 3,447 ms for its first frame and 3,235 ms for its exact-size
repaint. A repeat of the revised tiled path took 27.3 ms for estimated admission
and 2.08 ms for visible text. The worst animation-frame gap was 33.3 ms, with no
long tasks. An uncached scroll took 1.29 ms with a 33.3 ms gap. The main thread
made three small sample layouts during admission and none for the full text.

Those are measured runs, not a universal frame-time guarantee. An earlier tile
run had a 166 ms visible frame, with 164 ms inside `surface.flush()`. Ordinary
5,400-character ASCII through the original tile experiment also produced an
82 ms frame, 80 ms in that flush. The revised path had one 69 ms visible frame,
68 ms in flush; the forced-failure excerpt had a 157 ms frame, 143 ms in flush.
An initial uninstrumented trial reached 794 ms. A later WebGL call trace caught
only a 6.9 ms `getShaderParameter` wait. This evidence locates the measured
spikes in the native flush; it does not explain every spike or justify calling
it an unavoidable GPU floor.

The ownership change now covers measurement, painting, and visible hit-testing.
A full paragraph can take seconds to shape without holding the desktop's main
thread. The next frame only needs the pieces that can actually be seen.
