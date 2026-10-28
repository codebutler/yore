# Glyphs worker p95 tail and offset repaint probe

This experiment starts at merged main `3fe333483` (#2091). The production fix is the nonzero-offset regional composition change in `sdk/platform/renderer/skia-renderer.ts`; the other renderer edits in this branch are diagnostic only. The three Glyphs aliases and `scripts/bench-glyphs-mailbox-interleaved.js` are benchmark fixtures. Run `python3 dev-server.py 8156`, open `?user=worker-tail&saver=0&welcome=0&renderer=skia` with `bunx agent-browser`, set 1920×700, and set `localStorage["yore.apps.workerTraceDebug"]="1"` before opening the worker aliases. The script warms 50 triplets, then rotates all six orders for 100 measured main / worker-mailbox-off / worker-mailbox-on clicks. It reads semantic and frame stamps passively, without requesting exact layout. Add Help, Stickies, Text, Calendar, Usage, Cards, and Mail at y=330 for the ten-window run. Chrome 156, Apple M1 Pro, ANGLE Metal, DPR 1, cross-origin isolated.

## Attribution on merged #2091

| Windows | Host load before→after | Paired added p50/p95 ms | First eligible frame | Worker absolute p95 ms | Main absolute p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3 | 4.10→6.95 | +2.30 / +8.66 | 98/100 | 39.12 | 39.88 |
| 10 | 8.58→9.16 | +1.64 / +12.08 | 90/100 | 48.88 | 41.84 |

The 3-window paired p95 click made the first frame. It reached the worker selection at 27.21 ms versus the main control's 16.02 ms; worker update→present was 9.53 ms versus main's 12.06 ms. With ten windows, six of the eight largest paired gaps missed the first frame. Main-window frame ledger p50/p95 was 27.35/30.58 ms (3) and 29.78/32.56 ms (10): the shared frame already exceeds 16.7 ms without a worker update. The trace flag has measurable overhead, so use these samples for stage attribution rather than to replace #2091's untraced headline numbers. Raw records are `main-traced-3.json` and `main-traced-10.json`.

The first proposed culprit, the absolute 16.7 ms frame-end budget gate, was not responsible. In a balanced same-session diagnostic with 108 candidate clicks per arm (six click orders in each arm), the shipped gate and a forced-drain override recorded **zero over-budget skips** while the held candidate was checked. Paired p50/p95 was +1.51/+10.01 ms with the gate and +1.68/+11.58 ms with the override. First eligible frame counts were 104/108 and 103/108; candidate frame-ledger p50/p95 was 36.56/39.07 and 36.48/38.51 ms. Host load was 8.48→8.20 and 8.20→8.03, with no long tasks. The override is diagnostic only and should not ship. Raw records: `budget-compare-a.json`, `budget-compare-b.json`. An earlier 216-triplet attempt was contaminated by a concurrent high-CPU test run and is excluded.

## Correctness finding and fix

The regional composer compared a desktop-space region against `tree.left + tree.rect(rootId).left`, but `tree.rect()` **already includes** `tree.left`. It also added the offset twice for the full-window fallback. A mailbox patch to an offset window could update the shadow and record 2–3 damage regions, yet repaint **zero** pixels of that window in the first frame. In the 100-click ten-window diagnostic on old main, 3 of 7 clicks marked as second-frame had a mailbox win and 2–3 nonempty damage regions, but the first frame charged zero paint to that window. The pixel test with a root at x=150 fails on old main (changed pixel's red channel remains 255) and passes with the coordinate fix (green channel >240). The test also checks the full-window fallback and overlapping root against a full composition.

After the fix, the quiet-host sequential runs were:

| Windows | Host load before→after | Paired added p50/p95 ms | First eligible frame | Worker absolute p95 ms | Main absolute p95 ms | Worker/main frame-ledger p50 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 6.05→7.47 | +1.34 / +8.50 | 100/100 | 39.96 | 40.47 | 33.69 / 27.26 |
| 10 | 7.50→6.90 | +0.33 / +8.07 | 95/100 | 43.22 | 45.10 | 35.17 / 29.95 |

The before/after runs were separate sessions with same-session main controls, so these figures establish the correctness fix and direction, not an isolated causal p95 estimate. With the fix, the 3-window p95 paired click was a first-frame mailbox win: worker selection at 26.81 ms versus main at 16.71 ms, then update→present 10.62 versus 12.21 ms. The remaining paired p95 is therefore chiefly the earlier main selection versus later worker patch, with heavy shared-frame timing. The worker's *absolute* p95 was below the main control's in both fixed runs, but paired p95 still exceeds the design's ≤4 ms added budget. Glyphs stays worker opt-in. Raw records: `offset-before-10.json`, `offset-fixed-3.json`, `offset-fixed-10.json`.

## Validation after #2090 merged

While this investigation ran, #2090 merged. The final production patch is `b55809ea3` on top of main `5e444f007`. On the same browser and same ten-window layout, I ran the fixed code first, then reloaded the unmodified `5e444f007` renderer for baseline. Each page load had 50 warmup triplets before the 100 measured triplets; the ten-window baseline had a second 50-triplet warmup because its first warmup remained unsettled. All measured batches began and ended below host one-minute load 10 and had no long tasks. These are **separate page loads**, not an interleaved code-version A/B; each batch contains an interleaved main control.

| Windows | Code | Host load before→after | Paired added p50/p95 ms | First eligible frame | Worker absolute p95 ms | Main absolute p95 ms | Worker/main frame-ledger p50 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | main | 7.97→9.23 | −0.52 / +8.86 | 95/100 | 40.37 | 43.92 | 33.64 / 30.71 |
| 3 | fix | 7.63→7.32 | +2.20 / +6.42 | 99/100 | 37.17 | 38.90 | 31.08 / 26.33 |
| 10 | main | 8.63→8.50 | +6.90 / +17.61 | 55/100 | 55.74 | 44.90 | 30.02 / 34.17 |
| 10 | fix | 7.18→7.36 | +0.76 / +8.72 | 97/100 | 42.04 | 42.45 | 33.48 / 30.10 |

The large ten-window first-frame difference is consistent with the deterministic pixel failure, but host and page-load variation mean the latency difference is supporting evidence, not a controlled causal estimate. The changed pixel test fails against the current main renderer and passes against the fix. The final 3-window fixed frame-ledger p50/p95 is 31.08/33.70 ms for the worker and 26.33/30.69 ms for main; with ten windows it is 33.48/36.66 versus 30.10/35.20 ms. Both arms' charged frames remain above 16.7 ms. Raw per-click records are `latest-baseline3.json`, `latest-baseline10.json`, `latest-fixed3.json`, and `latest-fixed10.json`.
