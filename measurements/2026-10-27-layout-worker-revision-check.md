# Glyphs worker click latency: revision check and correction

The first packed-layout report compared a mixed protocol experiment's cold run with a **warmed** earlier same-frame study. Its +46.71 / +122.85 ms “object” click→present added median/p95 was not a valid baseline for current main. No production regression of that magnitude occurred.

## Matched revision check

Two tabs in one Chrome 156 / ANGLE Metal session served `8f19a9225` and then-current `origin/main` (`444c081f3`, whose production code is still current at `7e7297075`). Each tab had one worker Glyphs window and an identical main-thread Glyphs control. Both used default `yore.skia.layoutThread=auto`, `yore.apps.workerTraceDebug=1`, and `yore.canvas.clockDebug=1`. Both ran the exact same `scripts/compare-worker-main-revisions.js` (SHA-1 `e46250f38a6ae4874f82453ff785b55308a277d8`) after eight warmup pairs. Five 20-pair batches per revision alternated tab order, 100 worker/main pairs per revision. No update or presented frame was missing. One-minute host load across the session was 7.76–10.42 (briefly above 10); both revisions shared that load.

| Revision | Added click → presented frame p50 / p95 | Added semantic update p50 / p95 |
| --- | ---: | ---: |
| `8f19a9225` | +1.91 / +45.65 ms | +3.73 / +63.17 ms |
| `444c081f3` (current production code) | +1.65 / +33.99 ms | +4.22 / +34.74 ms |

Current main did **not** regress. The p95s are noisier than the earlier single-page session because these measurements switched active tabs every 20 pairs, but the comparison is simultaneous and balanced. A separate clean object-only run on the packing branch gave +2.44 / +38.78 ms over 20 pairs. Forcing `layoutThread=always` on current main gave +0.98 / +12.21 ms over 20 pairs, so that setting was not the cause of the +46 ms number.

## Why the first report's baseline was high

The earlier +1.20 / +9.63 ms result was the **balanced repeat after an initial 100-pair diagnostic and eight warmup pairs** in the same page. The packed-layout experiment pre-opened the windows but started its measured 100 pairs per arm with **zero click warmup**. Its raw clicks show a shared transient in both arms, localized to worker patch flush → main receipt:

| Segment of the mixed experiment | Object added click→present p50 | Packed added click→present p50 | Object / packed flush→receipt p50 |
| --- | ---: | ---: | ---: |
| First 25 pairs per arm | +97.97 ms | +95.56 ms | 89.45 / 92.94 ms |
| Next 25 pairs per arm | +93.05 ms | +100.08 ms | 87.79 / 84.26 ms |
| Final 25 pairs per arm | +1.91 ms | +2.84 ms | 2.54 / 2.58 ms |

That phase change happened while the sampled one-minute host load remained 6.37–8.66. It establishes a **run-phase / warmup method difference**, not whether cache population, short main-thread tasks, or another scheduler event caused the transient; the old trace did not cover that interval. A later mixed run on the same packing branch, after 108 clean warmup/control pairs, measured **object +1.11 / +9.23 ms** and **packed +1.64 / +15.30 ms** over 50 pairs per arm. The warmed object arm reproduces the prior +1.20 / +9.63 ms baseline.

The full-layout result count did not increase. With `yore.skia.layoutThreadDebug=1` and the same probe, 20 pairs produced **10 exact-read fallbacks and 10 full recovery results** on old, and **10 and 10** on current main. The debug call stacks point to the probe's `tile.measureLayout()` through `SkiaTree.rect`; an ordinary click is not itself issuing these exact reads. The packed experiment's first report correctly found that full replies are expensive but overstated their connection to steady click latency.

Raw five-batch pairs and one-second load samples are in `2026-10-27-layout-worker-revision-pairs.json`. The comparison used only reversible fixture changes in the detached revision worktrees; no production branch or PR is proposed. The packed prototype remains unmerged because it has no repeatable p95 win.
