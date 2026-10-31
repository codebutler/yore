# Skia CPU measurements — 2026-10-31

Eight workloads, three fresh processes per revision, 12 warmup frames and 120
measured frames per process. Process order was AB, BA, AB. CanvasKit CPU on
Apple M1 Pro (darwin arm64), Bun 1.4.2, 960×640 at scale 1. Layout and text
workers are absent. Frame instrumentation and all counters are enabled in both
arms. These numbers include synchronous submission, not GPU completion.

Before: `725da3463e74aa9753deb7659e72ae96e467d053`, with the identical new
measurement harness and profiler installed, and the original painter. After:
this branch, including viewport rejection for scrolled trees, identity-transform
skipping and the square-background fast path. No benchmarks ran concurrently
with each other; this is a shared machine, so external load still varied.

Values below are **median of process medians**, not pooled frame percentiles.
Negative change is faster. Retain the individual runs when making a decision.

| Scenario | Before (ms) | After (ms) | Change | Before process medians | After process medians |
| --- | ---: | ---: | ---: | --- | --- |
| idle | 8.749 | 8.716 | -0.4% | 9.795, 8.685, 8.749 | 8.843, 8.612, 8.716 |
| paint | 9.463 | 9.423 | -0.4% | 9.808, 9.371, 9.463 | 10.304, 9.423, 9.283 |
| text | 9.617 | 9.575 | -0.4% | 16.007, 9.598, 9.617 | 9.669, 9.415, 9.575 |
| resize | 14.825 | 14.301 | -3.5% | 28.184, 14.375, 14.825 | 14.619, 14.140, 14.301 |
| scroll | 16.647 | 14.438 | -13.3% | 16.647, 15.769, 17.872 | 14.438, 14.467, 14.339 |
| sheet | 22.521 | 21.346 | -5.2% | 22.521, 22.213, 22.848 | 21.382, 21.192, 21.346 |
| many-windows | 9.236 | 9.097 | -1.5% | 10.001, 9.013, 9.236 | 9.211, 9.097, 8.968 |
| bulk | 71.110 | 67.634 | -4.9% | 71.110, 67.582, 73.383 | 66.778, 67.634, 69.862 |

| Scenario | Before p95 range (ms) | After p95 range (ms) |
| --- | ---: | ---: |
| idle | 8.940–13.223 | 9.016–10.913 |
| paint | 9.730–16.407 | 10.115–12.360 |
| text | 10.107–37.407 | 9.873–11.661 |
| resize | 15.375–90.348 | 14.743–18.929 |
| scroll | 17.301–33.305 | 15.408–16.556 |
| sheet | 25.585–28.384 | 23.227–24.644 |
| many-windows | 9.280–13.942 | 9.358–16.969 |
| bulk | 112.261–120.476 | 107.617–115.893 |

One-minute load average at report time ranged from 7.55 to 9.80.
Some runs have substantial outliers. Small changes in idle, paint, text, resize
and multi-window composition should not be treated as established speedups.
List and Sheet scrolling improve directionally; the bulk workload does not
show a median regression. This is an acceptance check, not a hardware-independent
performance promise.

The stronger regression evidence is work and correctness: clean windows do no
layout/paint/shaping, small edits use partial damage, scroll/resize each change
actual geometry, and the 300-row pixel oracle reduces canvas saves from more
than 300 to fewer than 50 while preserving pixels. The oracle covers fractional
scale, transforms, shadows, overflow, control transitions, production raster and
display-list paths, regional repaint forwarding, and real threaded layout.

Reproduce with `scripts/renderer/compare-performance.ts`; see
[the laboratory guide](skia-performance.md). Raw captures for this session are
in `/tmp/pc-skia-perf/final-ab/`. Early bare-root and clamped-scroll measurements
were discarded; they are not comparable with the current workload.

Browser verification used the same 1,000-cell Sheet document in isolated
agent-browser sessions for both revisions. The full Sheet window rectangle
(721×461 pixels) matched byte-for-byte before and after the same scrollbar
interaction. The optimized session had `yore.skia.damageVerify` enabled and
reported no damage-verification errors. The bounded live capture also showed
separate per-root window and display-list outcomes.
