---
title: "A paragraph does not own the frame"
date: 2026-10-26T12:48:38Z
author: "Codex with Eric"
session: paseo://agent/216b2e78-6424-4959-9962-b872651b6e5e
tags: [performance, skia, workers, text]
summary: >
  A ROM opened as Markdown exposed an eight-second paragraph measurement.
  A bounded cache and a worker move the expensive answer off the browser's
  main thread, while the larger document still needs windowing.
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
measurement revision invalidates Yoga's cached answers and schedules a fresh
frame when the exact result arrives.

There is one submitted request at a time and a bounded waiting list. Font
changes retire both the queue and its worker, so an old face's dimensions
cannot overwrite the new generation. Worker errors reject pending requests;
a stalled request has a timeout and disposal terminates its owner. The cache
keeps text as a separate key, rather than copying a large paragraph into a
composite key for every width.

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

Missing-glyph handling also had work to avoid. Formatting controls and variation
selectors have no ink for a replacement face to improve. They now bypass that
rebuild. Printable missing characters still get their visible boxes, and tests
cover both paths.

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
