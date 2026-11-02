# #2107: expired worker hold without charging other windows

No production change or PR follows this experiment. Two bounded approaches
missed the same-run held-only gate. Raw 100-triplet vectors are in
`data/worker-expired-hold-tail/` on this branch.

## Method

Base: `e217944df` (`origin/main` on 2026-10-30). Chrome 156,
Skia/ANGLE Metal (Apple M1 Pro), 10 cores, DPR 1, 1920×700. Each batch used
50 warmup and 100 measured trusted-CDP release-input triplets in six balanced
orders. The arms were a held-only worker, the candidate worker, and main-thread
Glyphs. The corrected #2046 fixture passively stamped the actual selected tile
and target paint, checked real window geometry, and rejected missing updates or
completed frames. All measured runs had 100/100 first-eligible presentations,
trusted input, zero measured main long tasks, and one-minute host load below 10
at start and end. The driver checked load every ten triplets and would abort
above 12; none aborted. Each row below states its start/end load. The ten-window
fixture added seven ordinary visible windows below the click row.

The initial baseline used unchanged `origin/main` policy in both worker arms.
The two worker arms' different phase tails show why only same-run comparisons
support a candidate decision.

| Run / load | Held-only worker p95 | Identical worker p95 | Main p95 | Other-window p95 held / identical | Draws 1/2/3 held ; identical |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3a / 8.39→8.31 | 11.02 | 22.66 | 11.11 | 5.08 / 5.22 | 96/1/3 ; 91/7/2 |
| 3b / 8.31→7.80 | 10.55 | 10.86 | 9.26 | 5.40 / 5.39 | 98/1/1 ; 96/2/2 |
| 10a / 7.98→8.04 | 24.05 | 23.67 | 22.22 | 7.05 / 7.20 | 18/78/4 ; 28/71/1 |
| 10b / 8.04→7.87 | 25.08 | 25.18 | 22.25 | 7.40 / 6.89 | 27/68/5 ; 26/69/5 |

Times are milliseconds. “Other-window” is the frame-budget charge to roots
other than the clicked target. Worker-versus-main p95 and paired added median
are context; the #2107 gate compares candidate with held-only control.

## Frame-start read diagnostic

An expired patch was read only at frame start, joining the ordinary composition.
Frame-end retained the held-only drain. This never charged a regional second
pass to other roots, but did not consistently reduce the two-draw tail.

| Run / load | Worker p95 held / candidate / main | Other-window p95 held / candidate | Draws 1/2/3 held ; candidate | Mailbox wins held / candidate | Paired candidate added median |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3a / 6.48→7.12 | 10.90 / 21.26 / 20.62 | 5.34 / 5.15 | 96/2/2 ; 93/7/0 | 97 / 99 | +0.39 |
| 10a / 5.81→6.42 | 35.26 / 23.29 / 21.82 | 7.28 / 7.16 | 39/55/6 ; 22/78/0 | 94 / 100 | +1.40 |

The ten-window tail improved, but the three-window candidate p95 exceeded its
same-run control by 10.36 ms and two-draw clicks rose from 2 to 7.

## One bounded re-arm

The candidate combined the frame-start read with one extra 17 ms lease when
the input round was still unacknowledged at the 12 ms timeout. An answered
round released immediately. The frame-end drain remained held-only. The initial
lease covered timer scheduling jitter; one timeout decided whether to retain
the lease for the additional interval.

| Run / load | Worker p95 held / candidate / main | Other-window p95 held / candidate | Draws 1/2/3 held ; candidate | Mailbox wins held / candidate | Paired candidate added median |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3a / 4.84→4.39 | 10.11 / 11.02 / 9.53 | 4.97 / 5.20 | 100/0/0 ; 95/5/0 | 100 / 99 | +0.79 |
| 3b / 4.12→4.96 | 9.85 / 10.03 / 9.03 | 4.92 / 4.89 | 100/0/0 ; 100/0/0 | 100 / 100 | +0.59 |
| 10a / 4.27→4.75 | 22.45 / 23.17 / 21.95 | 7.39 / 7.49 | 81/15/4 ; 66/34/0 | 95 / 99 | +0.90 |
| 10b / 4.36→4.32 | 23.33 / 22.69 / 21.91 | 7.37 / 7.64 | 84/13/3 ; 85/15/0 | 96 / 100 | +0.68 |

The 3a and 10a click p95s exceeded held-only by 0.91 and 0.72 ms, over the
allowed +0.5 ms. At ten windows, the three-draw outliers disappeared, but
two-draw clicks increased in both repeats. Other-window p95 stayed within
+0.3 ms; that alone does not pass the gate.

## Root-only frame-end damage experiment

The candidate also tried an expired frame-end drain. It would recompose only
the changed root's bounded interior damage if no later root covered that
region. Otherwise it skipped that completed frame and invalidated the root for
the next ordinary composition. This avoids repainting other roots, but needs
retained front-root layers to handle the desktop's actual overlay order. The
root-only path was entered **zero times** in every run. In a separate warmup
diagnostic plus the later runs, 196 candidate frame-end checks found a later
root over the region and one found unbounded damage. The fallback caused the
large worker tail below.

| Run / load | Worker p95 held / candidate / main | Other-window p95 held / candidate | Draws 1/2/3 held ; candidate | Root-only wins | Paired candidate added median |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3a / 6.12→6.90 | 22.99 / 48.04 / 12.91 | 5.18 / 3.34 | 78/19/3 ; 23/77/0 | 0 | +33.99 |
| 3b / 6.06→6.93 | 22.45 / 47.10 / 20.17 | 5.26 / 3.15 | 75/20/5 ; 4/94/2 | 0 | +33.29 |
| 10a / 6.48→5.83 | 38.22 / 46.03 / 22.03 | 6.71 / 4.13 | 56/36/8 ; 1/96/3 | 0 | +13.35 |
| 10b / 5.44→5.00 | 38.22 / 45.74 / 21.55 | 7.07 / 4.02 | 65/28/7 ; 0/96/4 | 0 | +13.02 |

This rules out a cheap root-only second pass with the current composition
order. It does **not** evaluate a compositor with retained, reusable layers for
the roots above the changed root. That larger design remains open. The
first-eligible counter initially mistook a skipped frame for a presentation;
the final fixture requires `draw.result === true`. Only the corrected four
root-only runs appear above.

## Reproduce the variants

Run the repo server and pinned agent-browser at
`?user=bench2107&saver=0&welcome=0&renderer=skia`, set a 1920×700 viewport,
and set `localStorage["yore.experiment.workerExpiredHold"]` to `frame-start`,
`rearm`, or `root-only` before evaluating
`scripts/bench-glyphs-real-paired-setup.js`. The selection is read at setup.
Evaluate `scripts/bench-glyphs-real-paired-background.js` for ten windows.
Then run `bun scripts/bench-glyphs-real-paired-cdp.mjs <session> <output> 100`
only when one-minute host load is below 10. The production code in this branch
is an experiment toggle and must not be merged.

## Overlay-aware retained replay follow-up (#2205, 2026-11-01)

The production candidate at `0c3c7d960` corrected both defects above: it
classifies retained non-window overlays separately from covering application
windows, replays those overlays after the changed opaque window inside a clipped
interior region, and uses the ordinary regional/full present path on fallback.
The frame-start expired read remains off. This follow-up was measured in a
**temporary checkout** of that commit with only the three probe manifests,
paired harness, and a root-id gate that kept the control worker on main's
held-only frame-end drain. These probe files and gate were not added to #2205.

A single headed agent-browser session ran Chrome 156.0.8078.73 at 1920×700,
DPR 1, 10 cores. WebGL reported
`ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)`;
this was a real Metal run, not SwiftShader. Each timed row used 50 warmup and
100 measured trusted-CDP release-input triplets, the same six balanced orders,
three arms in one run (held-only worker, candidate worker, main-thread Glyphs),
and the corrected #2046 selected-tile/paint fixture. The ten-window rows added
seven visible windows below the click row. One-minute host load was checked
every ten triplets, with an abort threshold of 12; none aborted. Debug logging
was **off** in timed rows. Raw per-click vectors and environment metadata are
in the `overlay-aware-*.json.gz` files beside the earlier vectors.

All times are milliseconds. Draws are all completed `drawSurface` calls from
input through presentation, in buckets 1/2/3/4+; the unusual draw counts are
preserved as observed rather than normalized away. The first-eligible count
requires the draw result to be true and to paint the target's updated state.

| Windows / load start→end | Worker click p95 held / candidate / main | Other-window p95 held / candidate | First eligible held / candidate / main | Draws 1/2/3/4+ held ; candidate | Paired candidate added median |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3a / 5.28→4.69 | 20.46 / 17.34 / 12.91 | 5.16 / 4.67 | 94 / 97 / 100 | 1/82/10/7 ; 2/87/7/4 | +0.42 |
| 3b / 5.21→8.10 | 20.23 / 20.43 / 12.78 | 4.79 / 4.52 | 94 / 96 / 100 | 1/86/7/6 ; 1/85/9/5 | +0.77 |
| 10a / 9.05→7.88 | 22.33 / 21.53 / 17.18 | 3.97 / 4.05 | 100 / 100 / 100 | 0/0/99/1 ; 0/0/99/1 | +0.59 |
| 10b / 7.65→8.59 | 19.13 / 19.09 / 17.39 | 7.24 / 7.24 | 100 / 100 / 100 | 0/97/2/1 ; 0/95/5/0 | +0.33 |

The click p95 limit (candidate ≤ held +0.5) and other-window p95 limit
(candidate ≤ held +0.3) passed in every row. The strict first-eligible gate
failed at three windows: candidate 97/100 and 96/100, with held-only also
missing (94/100 both repeats). In the failed candidate samples, the first
completed draw after the selected-tile stamp still painted the held picture;
the next completed draw painted the update. All measured presented draws had
`draw.result === true`, all inputs were trusted, and no measured main-thread
long tasks occurred. This is a gate failure, though the misses are not unique
to the candidate.

Separate flag-on diagnostics used the same fixture with 50 warmup plus ten
measured triplets at each window count. At both three and ten windows,
`yoreExpiredDrain.dump()` reported `attempted=0`, `budgetSkipped=0`,
`rootOnly=0`, and no fallback reasons or overlay replay cost. Thus no late
in-order patch was available at frame end in these diagnostics, and the
root-only design's entry requirement was not met. The corrected skip counter
confirmed that the earlier software-GL smoke's many “skips” were idle windows,
not pending patches. The diagnostic vectors are preserved separately and were
not included in the timed rows.

**Decision:** #2107 fails the brief's every-repeat gate and the nonzero
root-only-entry gate. The bounded overlay-aware attempt did not demonstrate a
benefit from expired frame-end draining; the numeric p95 comparisons mostly
compare the control and candidate without a root-only entry. Close #2107 as
won't-fix for this design, citing this follow-up and the earlier experiment.
