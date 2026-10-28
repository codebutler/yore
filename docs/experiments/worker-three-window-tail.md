# #2046 three-window worker click tail

## Reproduction

This experiment starts from exact `origin/main` `2cf466b80`. The only runtime
change is an experiment switch in `ShadowTree.#beginPresentationHold`: the
worker control keeps the shipped 12 ms hold, while the candidate keeps the
picture for 20 ms. The third Glyphs window runs on main. The two worker
aliases and the CDP scripts are fixtures, not proposed product code.

Use `python3 dev-server.py 8166`, a fresh `bunx agent-browser` session at
1920×700 with `--args "--no-sandbox,--use-angle=metal"`, and
`?user=worker-tail&saver=0&welcome=0&renderer=skia`. Run
`scripts/bench-glyphs-real-paired-setup.js` with `agent-browser eval --stdin`.
For ten windows, first run `scripts/bench-glyphs-real-paired-background.js`
to add seven ordinary windows. Then run
`bun scripts/bench-glyphs-real-paired-cdp.mjs <session> <output> 100`.
Each run has 50 warmup and 100 measured triplets in six balanced orders,
trusted CDP release timestamps, passive semantic stamps and target-paint
verified first-eligible frames. The setup skips an already-selected tile;
otherwise a main-control click can produce no semantic change. The driver
rejects any missing update or presented frame and samples host load every ten
triplets, aborting above 12. Raw vectors are compressed under
`data/worker-three-window-tail/`.

Chrome 156, ANGLE Metal on Apple M1 Pro, ten cores, DPR 1, 1920×700. The
one-minute host load was below 10 at each start and end. No measured main
long tasks overlapped these clicks.

## Where the extra frame comes from

The slowest ten clicks from the 12 ms worker control in the fully stamped
three-window `trace-3b` run have these median stages (ms):

| Stage | Worker slowest 10% | Main slowest 10% |
| --- | ---: | ---: |
| Release → relay | 4.07 | — |
| Relay → post | 0.72 | — |
| Post → worker handler | 0.17 | — |
| Worker handler → flush | 0.97 | — |
| Flush → main receipt | **15.61** | — |
| Receipt → apply start | ~0 | — |
| Apply start → apply end | 1.19 | — |
| Release → semantic selection | 21.67 | 5.42 |
| Semantic selection → presented draw start | 12.48 | 12.48 |
| Presented draw start → present | 4.26 | 3.36 |
| Release → present | 38.13 | 21.20 |

All ten slow worker clicks missed the mailbox; they painted on their third
observed draw. A representative click flushed its patch 6.33 ms after
release. The 12 ms hold ended about 16.09 ms after release, then a draw at
18.14–20.74 ms painted the old picture. The port delivered the patch at
21.99 ms; the next draw at 34.81–38.76 ms painted the selection. Main applied
selection at about 5 ms and painted on its second draw, around 18–21 ms.

This is a hold-deadline/frame-phase miss. The patch is ready before the
second draw, but the hold expires just before it, so the renderer cannot
consume its shared mailbox. The light three-window scene finishes that draw
before the port delivery task runs. At ten windows the longer composition
often overlaps the worker response: the 12 ms control had 85 and 94 mailbox
wins per 100 clicks, compared with 49 and 54 at three windows. The 20 ms
candidate had 96–100 wins. These stamps do not prove why Chrome delays the
port task by ~15 ms; they do show why that delay costs a whole extra frame.
Idle-frame scheduling and rAF throttling do not explain this tail: both
worker and main had a second draw around 17–18 ms after release.

## Interleaved hold experiment

Times are milliseconds. Worker candidate uses 20 ms; worker control uses
the shipped 12 ms. Main is the same-triplet ordinary Glyphs window.

| Windows / load start→end | Control p50/p95 | Candidate p50/p95 | Main p50/p95 | Candidate added median | First eligible candidate | Other-window p95 control/candidate/main |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 / 9.49→8.59 | 19.12/38.17 | 18.97/22.59 | 11.13/20.52 | +2.06 | 100/100 | 5.44/5.69/4.14 |
| 3 repeat / 7.06→6.61 | 17.67/38.12 | 11.41/22.28 | 16.29/21.15 | +1.12 | 100/100 | 5.60/5.67/4.13 |
| 10 / 4.88→8.15 | 20.10/23.21 | 20.00/22.11 | 17.99/21.03 | +1.45 | 100/100 | 6.64/6.85/4.72 |
| 10 repeat / 6.44→7.74 | 20.02/22.88 | 19.69/22.60 | 17.83/20.87 | +1.99 | 100/100 | 6.34/5.02/4.92 |

The longer hold reliably removes the extra three-window frame, but it fails
the revised gate: worker absolute p95 remains above main in all four runs,
candidate added median exceeds 1.5 ms in two runs, and ten-window
other-window charge exceeds main in both runs. No production PR or
worker-by-default change follows from these measurements.

An additional 4 ms delayed mailbox-poll experiment showed no worker p95
improvement in its valid samples. Its main-control semantic updates failed
throughout that run, so the run is discarded as an acceptance measurement.

## Raw files

- `trace-3b.json.gz`: exact-main 12 ms/12 ms diagnostic with cross-thread
  input stamps and per-draw history.
- `hold3.json.gz`, `hold3r.json.gz`, `hold10.json.gz`, `hold10r.json.gz`:
  interleaved 12 ms/20 ms/main runs with every click and frame stamp.
