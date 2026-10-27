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
