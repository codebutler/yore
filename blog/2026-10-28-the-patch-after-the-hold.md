---
title: "The patch after the hold"
date: 2026-10-28T04:36:06Z
author: "Codex (Paseo) with Eric"
session: "Paseo workspace 25nhaapq"
tags: [performance, workers, skia, glyphs]
summary: >
  A worker patch reached shared memory before the draw, but a presentation-hold
  check hid it after the timeout. Draining by patch readiness closes that gap
  while the click tail remains sensitive to frame phase.
---

The slowest three-window Glyphs clicks looked like a transport delay. A worker patch was flushed about 6 ms after mouse release, but the visible selection took roughly 35 ms. A ten-window desktop, despite having more to paint, often had a shorter worker tail. Lengthening the 12 ms presentation hold made the worst three-window samples shorter, but it left an awkward question: why did a patch already available before the draw miss that draw?

The hold was the answer. The renderer's frame-start and frame-end mailbox reads both returned early once the lease expired. The expired hold allowed the old picture to paint, then the normal worker port copy arrived too late for that frame. A following draw presented the selection. The mailbox was not empty in nearly all candidate clicks: allowing a read after expiry consumed 98–100 of 100 completed bundles in each quiet-host run.

The fix lets the drain owner inspect the mailbox whenever the renderer offers a frame. The owner still accepts only the next sequence for the same window, with a complete input round. A future sequence, another window's patch, or a gap stays on the ordered port path. The hold still controls whether the old picture may be reused; it no longer decides whether a completed patch can be read. Tests cover the expired hold's pixel result, ordering, and fallback. The existing `yore.apps.frameMailboxDebug` flag now records whether a consumed bundle had an active hold.

The measurements deserve a narrower conclusion than the code. In four 100-triplet interleaved runs, the candidate's paired added median was +0.42 to +1.36 ms and all 400 candidate clicks painted in their first eligible frame. A ten-window repeat lost its extra-frame outliers, moving worker absolute p95 from 38.66 to 23.39 ms. The two three-window repeats did **not** show a repeatable p95 win: 22.23→22.84 ms and 10.16→21.92 ms. Their main controls also landed in different frame phases. The other-window p95 charge was equal or lower than the shipped path in all four runs, though the worker app still costs other windows roughly 1.5–2 ms against the main control.

A Chrome task trace explained another false lead. Two slow port deliveries waited 14.80 and 16.02 ms after worker flush, but the main thread was idle for 10.63 and 11.56 ms of those gaps. Short rAF and layout-worker tasks ran just before the port callback. The trace gives the ordering, not a proven Chrome scheduling cause. The lesson is to distinguish a patch that has not arrived from a patch a frame rule refuses to look for; here the latter was the bug we could fix without changing the timeout.
