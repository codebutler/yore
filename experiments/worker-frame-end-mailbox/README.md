# Worker frame-end mailbox experiment

The production implementation is commit `e6bfa0d58` (parent of this experiment branch). The files in this branch add benchmark-only Glyphs aliases and passive click probes. They are deliberately excluded from the production PR.

## Method

Run `python3 dev-server.py 8156` and open `http://localhost:8156/?user=mailbox-interleaved&saver=0&welcome=0&renderer=skia` with the repository-pinned `bunx agent-browser` on ANGLE Metal. Set viewport to 1920×700. Run `scripts/bench-glyphs-mailbox-interleaved.js` via `bunx agent-browser eval --stdin` with `globalThis.__glyphsPairedPairs=50` for warmup, then 100 for measurement. The script opens three 640×540 Glyphs windows: a worker whose mailbox was disabled when spawned, a worker whose mailbox was enabled when spawned, and a main-thread control. It rotates all six click orders across triplets, passively observes the selected semantics and the presented Skia frame, and does not request exact layout. Its `perClick` records include stage stamps, frame time, other-window time, and long tasks. Quantiles use nearest rank. The original two-window probe and its six exploratory runs are also in this directory.

Chrome 156, Apple M1 Pro, DPR 1, ANGLE Metal, cross-origin isolation enabled. For the clean interleaved run, the host one-minute load was 6.41 immediately before and 7.57 immediately after the 100 triplets. The repeat began at 7.57 but ended at 14.33, so it corroborates direction but does not satisfy the quiet-host condition. No long tasks occurred in either measured 100-triplet run.

## Interleaved click to presented frame (ms)

| Run | Mode | p50 | p95 | First eligible frame |
| --- | --- | ---: | ---: | ---: |
| clean | Main | 35.13 | 41.60 | 100/100 |
| clean | Worker, mailbox off | 44.84 | 52.11 | 1/100 |
| clean | Worker, mailbox on | 35.68 | 38.71 | 99/100 |
| high-load repeat | Main | 36.04 | 42.30 | 100/100 |
| high-load repeat | Worker, mailbox off | 45.82 | 51.74 | 0/100 |
| high-load repeat | Worker, mailbox on | 36.36 | 39.53 | 96/100 |

Paired added worker-vs-main p50/p95: off **+9.31/+19.08 ms**, on **+0.56/+7.59 ms** in the clean run; off +9.59/+17.60 ms, on +0.18/+6.80 ms in the repeat. The mailbox improves the p95 but misses the design's ≤4 ms p95 budget. Glyphs remains worker opt-in.

The mailbox arm spends more time in a worker click's frame: 19.78/23.59 ms p50/p95 versus 6.90/8.10 ms for the disabled arm, since it may compose again before present. Other windows together cost 7.82/8.77 ms during a mailbox click, versus 2.19/5.44 ms during a disabled-worker click. These are frame cost measurements, not proof that the mailbox alone caused all the difference; the same-session balanced arms control for host and scene.

The two-window runs measured paired added click-to-present p50/p95 at +8.52/+19.74 ms (disabled, 1/100 first-frame), +9.93/+19.33 ms (disabled repeat, 1/100), +3.43/+11.27 ms (earlier mailbox), and +0.11/+10.63 ms (final mailbox, 98/100). The interleaved three-arm run is the primary result.

The apparent ~15 ms input-to-relay prefix is shared desktop input work: the probe timestamps before synchronously dispatching pointermove, pointerdown, and pointerup. In the final two-window run, worker input-to-relay was 15.35 ms p50; the three event dispatches consumed roughly 6.4 + 5.5 + 4.1 ms. Main-thread selection occurred about 15.7 ms after the same starting stamp. These synthetic events do not establish hardware input or rAF alignment.

## Review revision: bounded, window-scoped drain

Production head `32ec24c17` limits the second flush and pointer preparation to drained trees. Its second composition clips to the affected window's changed-node damage and repaints only roots that intersect that clip. It skips the frame-end drain when elapsed frame time plus the observed patch and GPU flush costs exceed 16.7 ms. A normal ordered port reply remains the fallback. The mailbox is negotiated only when a Skia root mounts and only for an app that opts into this optimization; Glyphs is opted in, while Tips and Wren Calc do not pay its encode cost. Encoding happens after the authoritative port post. The client tests cover gaps, duplicates, a slot belonging to another window, and close/death/HMR cleanup.

The final-head probe used the same passive three-arm script, 50 warmup triplets, then 100 measured triplets rotating all six orders in a single session. Chrome 156, Apple M1 Pro, ANGLE Metal, DPR 1, 1920×700, cross-origin isolation enabled. Host one-minute load was **8.50→8.63** for three windows and **7.73→6.98** for ten windows. The ten-window desktop added Help, Stickies, Text, Calendar, Usage, Cards, and Mail beneath the three Glyphs windows. No long tasks occurred in either measured batch. Raw per-click records: `review-final-3-window-100.json` and `review-final-10-window-100.json`.

| Windows | Mode | Click→present p50/p95 ms | Paired added vs main p50/p95 ms | First eligible frame | Other windows charged p50/p95 ms | Frame ledger total p50/p95 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 3 | Main | 35.02 / 40.79 | — | 100/100 | 6.64 / 7.67 | 26.86 / 32.04 |
| 3 | Worker, mailbox off | 44.31 / 51.02 | +9.12 / +18.55 | 0/100 | 2.14 / 5.58 | 10.21 / 13.15 |
| 3 | Worker, mailbox on | 35.43 / 38.02 | +0.13 / +7.20 | 98/100 | 6.54 / 7.63 | 32.12 / 34.26 |
| 10 | Main | 38.32 / 41.83 | — | 100/100 | 8.25 / 10.04 | 29.59 / 33.00 |
| 10 | Worker, mailbox off | 49.10 / 57.00 | +10.64 / +21.10 | 0/100 | 3.11 / 6.57 | 11.95 / 15.06 |
| 10 | Worker, mailbox on | 38.30 / 41.79 | −0.55 / +8.51 | 95/100 | 7.86 / 8.95 | 34.64 / 36.47 |

“Frame ledger total” is `windowBudget.chargedMs + desktopMs`, a sum of accounting charges in the presented frame, not an independently timed frame wall duration. The mailbox often brings the update into the current presentation frame, but neither the 3-window nor the 10-window ledger meets a 16.7 ms total. Its p95 added click latency still misses the ≤4 ms design budget, so Glyphs remains worker opt-in. The other-window charge with mailbox on is close to the same-frame main control; comparing only to mailbox off would compare different presentation work.

The worker-flush probe `scripts/bench-tips-mailbox-flush.js` measured 100 post-warmup Tips key presses with the global mailbox switch off/on: **0/0.005 ms** versus **0.005/0.010 ms** p50/p95 in the final repeat (`review-final-tips-flush-100.json`), with `frameMailboxEnabled=false` in both arms. The preceding repeat was 0.005/0.005 ms in both arms. These are at the timer's resolution; Tips has no mailbox serialization. Wren Calc uses the Wren worker path rather than the native app-worker runtime, so this mailbox's worker-flush metric does not apply to Calc. Before the Tips opt-out, the mailbox had added about 0.045/0.075 ms to Tips flush p50/p95 and produced no same-frame wins. For Glyphs, the previous 100-click on/off flush comparison was **0.005/0.005 ms** versus **0.015/0.030 ms** p50/p95.
