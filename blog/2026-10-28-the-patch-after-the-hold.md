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

The fix lets the drain owner inspect the mailbox whenever the renderer offers a frame. The owner still accepts only the next sequence for the same window, with a complete input round. A future sequence, another window's patch, or a gap stays on the ordered port path. The hold still controls whether the old picture may be reused; it no longer decides whether a completed patch can be read. Tests cover the expired hold's pixel result, ordering, and fallback.

Review caught a second state bug: when the drain did apply a completed patch after timeout, the shadow could still leave `presentationTimedOut` latched. That could make the next input start without a hold until the port ack arrived. A completed patch for the latest posted round now clears the latch; stale or incomplete rounds cannot. The same review noticed the new debug flag would log twice every idle frame, so it now records hold-start state and applied or changed deferred bundles only. A regression test drives the timeout, stale patch, later completed patch, and next hold.

The measurements deserve a narrower conclusion than the code. In a new set of four quiet-host 100-triplet interleaved runs, the candidate's paired added median ranged from +0.95 to +3.04 ms and all 400 candidate clicks painted in their first eligible frame. Its worker absolute p95 versus the held-only control was 10.44/10.01 and 24.97/24.63 ms at three windows, then 23.51/24.75 and 23.55/23.96 ms at ten. Draws-to-present counts showed two more candidate two-draw clicks in one three-window run, two fewer in the other, and fewer in both ten-window runs; all five control three-draw clicks disappeared. A separate flag-gated 100-triplet diagnostic found no hold start with `timedOut: true` in either arm. Its three candidate two-draw clicks began with an active hold and the worker flush came after that first draw.

The other-window frame cost also matters. In the new ten-window runs, the candidate's other-window p95 was 6.82/6.95 ms versus 4.18/4.75 ms for the held-only control. An earlier four-run sample had shown no increase; the new sample withdraws that general claim. Earlier presentation of a worker patch can charge more work to the same frame. The strict worker-versus-main p95 and added-median gates still fail, so this is a bug fix with a measured tradeoff, not a worker-by-default decision.

A Chrome task trace explained another false lead. Two slow port deliveries waited 14.80 and 16.02 ms after worker flush, but the main thread was idle for 10.63 and 11.56 ms of those gaps. Short rAF and layout-worker tasks ran just before the port callback. The trace gives the ordering, not a proven Chrome scheduling cause. The lesson is to distinguish a patch that has not arrived from a patch a frame rule refuses to look for; here the latter was the bug we could fix without changing the timeout.
