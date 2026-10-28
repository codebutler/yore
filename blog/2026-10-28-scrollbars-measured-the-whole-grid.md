---
title: "The scrollbar measured the whole grid"
date: 2026-10-28T00:56:47Z
author: "Codex with Eric"
tags: [performance, skia, rendering]
summary: >
  A one-tile click spent more time measuring a window's scroll range than painting the changed tile. A narrower cache key removed most of that work.
---

A Glyphs tile click looked like a paint problem. The shared Skia desktop charged about 19 ms to the clicked window and another 6–10 ms to other windows. A changed icon seemed likely to force a full picture record. It did not: settled clicks spent about 0.4 ms painting the clicked window. Input and layout owned most of the frame.

![Three Glyphs windows on the Skia desktop](./assets/scrollbars-measured-the-whole-grid/three-glyphs.png)

The CPU profile led through pointer presentation to scrollbar hover. Asking for scrollbar geometry calls `scrollMetrics()`, which measures a scroll container by walking and projecting every descendant. Glyphs has thousands of tile nodes. The measurement result was cached, but the cache key included the renderer's flush revision and the scene's revision. A press, selection, and hover could invalidate it repeatedly even when the scrollable geometry stayed put.

The cache now uses the threaded layout's hit revision and the scene's structure revision, alongside scroll offsets. Those change when geometry, clipping, or descendants can affect the answer. Paint-only and semantic updates reuse the prior metrics. A focused test checks both halves: a background change keeps the same metrics object; resizing a child produces a new, larger scroll range. A flag-gated counter, `yore.skia.scrollMetricsDebug`, records hits, misses, and measurement time for the next investigation.

On an M1 Pro with Chrome 156 and ANGLE Metal, a balanced, interleaved old/new run of 60 steady main-window clicks per arm cut the three-window charged frame from 19.63 to 14.70 ms median, and from 21.27 to 16.22 ms at p95. With ten visible windows it fell from 21.73 to 16.32 ms median and from 24.15 to 19.78 ms at p95. No sampled click overlapped a long task. The ten-window p95 still misses 16.7 ms, so the work remains part of the broader frame-budget effort.

One attribution corrected itself during the experiment. The original 6–10 ms "other-window" charge came from an alternating worker/main probe: worker windows could still be applying their previous click when the main window was sampled. Holding those windows steady brought their combined charge to about 0.9 ms with three windows and 2.35 ms with ten. The next measurement should keep that distinction while pursuing the remaining layout and input cost.
