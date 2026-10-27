# Worker patch scheduling: main versus priority-only

The probe in `scripts/diagnose-glyphs-present.js` measured the first completed Skia frame containing a Glyphs tile selection. Each run had 100 adjacent worker/main pairs, five warmup pairs, balanced click order, no missing frames, Chrome 156, ANGLE Metal on an Apple M1 Pro, dpr 1, and a visible 1280×577 desktop with two 640×540 Glyphs windows. A clean `origin/main` at `8f19a9225` had only the temporary `glyphs-main-control` app and the probe added. The priority arm at `1a3c75506` used the same main base and the experiment switch `fastPatch=false`: it posted a user-blocking task poll during the input round without publishing a shared slot. The 1-minute host load was sampled every second during each run.

| Run | Load range | Paired added click→present p50 / p95 | Paired added click→semantic p50 / p95 | Main long tasks |
| --- | ---: | ---: | ---: | ---: |
| Main, trace off | 4.13–5.61 | +1.12 / +13.16 ms | +2.60 / +11.90 ms | 3 |
| Priority only, trace off | 5.85–6.33 | +1.35 / +35.05 ms | +3.96 / +34.53 ms | 1 |
| Main, trace on | 5.88–6.30 | +1.20 / +9.70 ms | +5.22 / +9.95 ms | 2 |
| Priority only, trace on | 7.26–8.44 | +1.66 / +9.44 ms | +4.96 / +12.76 ms | 6 |

All values are nearest-rank percentiles of worker-minus-adjacent-main samples. The sessions were sequential, and their load ranges were not identical. They establish no repeatable improvement from priority-only polling. The earlier three-arm run on this probe's previous main base (`measurements/2026-10-27-worker-patch-present-metal.json`) also found priority-only p95 +37.41 ms, versus slot +40.81 ms, at higher load. None meets the ≤1.5 / ≤4 ms screen budget.

## Stage attribution on current main

With tracing enabled, the 100-pair main run had worker stage p50/p95 (ms): input→relay 14.51/16.83; relay→post 2.19/2.63; post→worker 0.11/0.13; worker→patch flush 1.11/1.26; flush→main receipt 2.96/5.86; apply 3.63/4.68; selected semantic value→completed frame 16.21/36.55. Worker window frame layout was 2.40/3.38 and paint 5.66/28.12. These marginal percentiles are descriptive; the slowest five paired clicks give the causal distinction:

| Added click→present | Flush→receipt | Semantic update→present | Worker window paint | Observed bottleneck |
| ---: | ---: | ---: | ---: | --- |
| +46.21 ms | 61.57 ms | 18.78 ms | 4.47 ms | Main receipt scheduling |
| +34.60 ms | 31.12 ms | 39.76 ms | 4.98 ms | Main receipt and next-frame wait |
| +30.91 ms | 30.68 ms | 36.91 ms | 4.58 ms | Main receipt and next-frame wait |
| +13.49 ms | 3.10 ms | 44.39 ms | 34.07 ms | Heavy window paint |
| +10.08 ms | 4.92 ms | 13.14 ms | 4.75 ms | Small scheduling/apply costs |

Three of the slowest five had a 30–62 ms gap **after the worker had posted the patch** and before main received it, with only 4–5 ms of worker-window paint; the worker handler and post→worker stages stayed near 1 ms and 0.1 ms. One click did spend 34 ms painting Glyphs. No ≥50 ms main long task overlapped those three worker click intervals, so a single long task does not explain every gap.

The earlier higher-load three-arm run shows what happens when the slot removes that gap: its slowest five slot clicks reached main in 1.4–2.1 ms, but spent 60–101 ms from semantic update to completed frame. Three of those five painted Glyphs for only 5–6 ms; the other two painted for 28–36 ms. Thus the strict p95 tail has two main-side owners: worker message delivery/queueing on the ordinary port, then frame scheduling/presentation after early delivery. Heavy Glyphs paint contributes to some outliers, but is not the general cause. The next fix should measure the renderer frame boundary and apply an already-arrived worker patch before that window's paint in the same frame, using the existing damage and picture cache. It should avoid a repeated user-blocking poll and preserve the 12 ms hold deadline and main-owned input paths. This is a proposal, not implemented here.

Raw per-click stage vectors, pair deltas and sampled loads are in `2026-10-27-worker-patch-main-vs-priority.json`.
