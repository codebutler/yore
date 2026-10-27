# Immediate worker-patch frame: experiment outcome

A fresh branch from `origin/main` at `6189ca669` tagged native worker patches during renderer apply. The prototype changed only the worker-patch path: after the window's 12 ms presentation hold cleared, it canceled the pending animation-frame callback and drew the Skia desktop in a microtask. A page-global experiment switch chose normal or immediate scheduling for each click. This code is **not proposed for merge**.

Chrome 156, ANGLE Metal on an Apple M1 Pro (10 cores), dpr 1, visible 1280×577 Skia desktop, two 640×540 Glyphs windows, worker Glyphs opt-in. The same page interleaved normal and urgent arms, with each worker click adjacent to the main-thread Glyphs control. The probe waited for the first completed Skia frame containing each selection before the next click. Eight warmup pairs preceded the first run. One-minute host load was sampled every second during the batches; no batch crossed 10. `yore.apps.workerTraceDebug=1` and `yore.canvas.clockDebug=1` were enabled throughout.

| Series | Pairs per arm | Worker/main order | Load range | Normal added click→present p50 / p95 | Urgent added click→present p50 / p95 | Missing frames |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| Diagnostic (four 50-pair batches) | 100 | 52/48 split per arm | 4.21–5.91 | +1.75 / +11.11 ms | +2.35 / +27.50 ms | 0 |
| Balanced repeat (48, 52, 48, 52 pairs) | 100 | Exactly 50/50 per arm | 3.97–5.83 | +1.20 / +9.63 ms | +1.93 / +9.25 ms | 0 |

Values are nearest-rank percentiles of each worker-minus-adjacent-main click→first-completed-Skia-frame pair. In the balanced repeat the urgent p95 was worse in batches 1, 2 and 4 (24.26 vs 12.58, 8.62 vs 4.64, 9.02 vs 3.16 ms); only batch 3 favored urgent (9.25 vs 12.29 ms). The 0.38 ms aggregate p95 edge in the repeat is smaller than the across-batch variation, while its median is 0.73 ms worse. The first 100-pair series showed a large p95 regression. **There is no repeatable p95 win.** Neither run meets the ≤1.5 ms median / ≤4 ms p95 added budget.

## Why a patch can wait 31–62 ms without a long task

The first diagnostic batch also captured a 249,376-event Chrome DevTools trace through `agent-browser profiler`, with User Timing marks on each input and completed frame. `yore.canvas.clockDebug` reported **zero** frame gaps above its 250 ms stall threshold. Per-click frame timestamps still showed missed 60 Hz beats: the traced 62.91 ms worker patch post→main receipt gap had a 50 ms frame-clock interval. The main-thread RunTask timeline explains it:

1. A **29.88 ms** task ran `LayoutWorker.#worker.onmessage`; **25.77 ms** of it was structured-clone deserialization of a layout-worker message.
2. Immediately afterward, a **32.93 ms** `requestAnimationFrame` task ran the Skia desktop frame callback.
3. The app-worker patch message began after those tasks. Only about **0.03 ms** of the post→receipt interval was main-thread idle time.

Neither task reached the PerformanceObserver long-task threshold of 50 ms, which is why that click recorded zero long tasks. A second 28.41 ms post→receipt gap in the same trace sat behind a 28.32 ms rAF task and short layout-worker messages. After that second patch arrived, the urgent variant's worker-message task ran **37.63 ms**, including **33.01 ms** in the immediate Skia draw. This moves renderer work into the message task and can itself delay later messages.

The gap is main-thread task contention, not an independently throttled page frame clock and not slow worker execution. The trace does not establish which window owned every millisecond of the rAF task. The next investigation should bound layout-worker message deserialization and renderer frame work before trying another urgent presentation path; the immediate-frame prototype is retired here.

Raw paired samples, stage vectors, frame-clock intervals and per-batch loads are in `2026-10-27-worker-same-frame-metal.json`. The `2026-10-27-worker-same-frame-task-excerpts.json` file preserves the relevant main-thread RunTask and nested event records from the Chrome trace, plus the full trace's SHA-256 for provenance. The experiment script is `scripts/diagnose-glyphs-present.js`.
