# Worker input tail: immediate relay experiment

**Correction:** the original paired tables below used a requested main-window
x position of 1300, while the desktop clamped that 640 px window to x=1280 on
a 1920 px viewport. The harness clicked at the requested position, so some
main-control clicks missed their intended tile. Those paired percentiles are
invalid for a budget decision. The harness now reads the actual frame position
and rejects any click without a semantic update; corrected results appear
below. The stage timings within each worker arm remain useful
as diagnostics.

Part of #2046. Branch `experiment/worker-tail-immediate` keeps the prototype and
the passive, interleaved Glyphs harness. The `control` worker uses the shipped
microtask relay; `candidate` posts the interactive press before the relay
callback returns. Both use the shipped frame-end mailbox. The third Glyphs
window runs on main. The aliases are measurement fixtures only.

## Method

Chrome 156, ANGLE Metal on Apple M1 Pro, DPR 1, 1920×700 Skia desktop. Three
Glyphs windows are visible; the 10-window condition adds seven ordinary app
windows. The harness warms each arm with 50 triplets, then samples 100
triplets in all six balanced orders. Each synthetic click dispatches
pointermove/down/up, then passively observes the selected semantic value and
the first presented frame. It does not call `measureLayout` or force an exact
layout read. A per-sample long-task observer, window-budget ledger, and
optional `yore.apps.workerTraceDebug=1` stamps cover relay, worker handler,
patch flush, main receipt and apply. The 1-minute `uptime` load was below 10
before every listed measurement; it was 5.08→5.57 for the untraced 3-window
run, 7.45→8.04 and 6.67→6.52 for the two untraced 10-window runs. The traced
10-window run was 7.09→7.58; the traced 3-window run ended at 12.33, so treat
that run as diagnostic. No long tasks were observed in these measured runs.

All times are milliseconds. Added p50/p95 are paired click→present
candidate or control minus the main click in the same triplet. The strict
budget remains ≤1.5/≤4 added.

| Run | Control over main | Immediate over main | First eligible frame, control / immediate |
| --- | ---: | ---: | ---: |
| 3 windows, trace off | −0.19 / +8.25 | −0.95 / +5.70 | 98 / 100 |
| 10 windows, trace off | −1.55 / +9.02 | −0.66 / +7.84 | 95 / 100 |
| 10 windows, trace off repeat | −1.49 / +7.67 | −0.29 / +7.92 | 98 / 100 |
| 10 windows, trace on | +1.37 / +13.96 | +1.27 / +8.84 | 94 / 99 |

The quiet, untraced 10-window repeat does not reproduce a p95 win. The
candidate's median target-window frame cost was 25.9 and 26.4 ms in those
two runs, versus 22.1 and 22.6 ms for the control. The candidate used the
frame-end mailbox in 94/100 and 89/100 clicks; the control used it in 21/100
in both runs. That earlier delivery moves work into the current frame. A
position-swapped diagnostic run still had a higher candidate target-window
cost, so window position alone does not explain the difference. Its ending
load exceeded 10, and it is excluded from the budget table.

## Stage attribution

The 10-window traced run's all-click median/p95 stages were:

| Stage | Control | Immediate |
| --- | ---: | ---: |
| Input start → press relay | 19.94 / 22.25 | 19.34 / 21.44 |
| Relay → post | 6.14 / 7.16 | 0.04 / 0.05 |
| Post → worker handler | 0.11 / 0.52 | 0.13 / 1.17 |
| Worker handler → patch flush | 1.29 / 2.34 | 1.24 / 2.33 |
| Patch flush → main receipt | 2.39 / 3.94 | 5.79 / 8.24 |
| Main receipt → apply start | 0.00 / 0.01 | 0.00 / 0.01 |
| Apply | 2.93 / 3.38 | 3.39 / 4.02 |
| Input start → selection | 30.19 / 33.30 | 27.11 / 30.13 |

The compressed per-click vectors for that run and the untraced runs are in
`docs/experiments/data/worker-tail-immediate/` on this experiment branch.

For the slowest 10% of control-versus-main paired clicks in that run, median
relay→post was 6.59 ms, flush→receipt 5.75 ms (range 1.32–25.41), and the
worker's preceding task had finished 180–313 ms before each of the three
slowest clicks. The worker was not queued behind an earlier hover round or
busy running the app; post→handler was normally under 1 ms. There were no
main-thread long tasks overlapping these clicks. A separate instrumented
microtask timeline showed two activation-related `MountedRoot.flush` jobs of
roughly 2–4 ms each before the queued relay callback. An immediate post
lets the worker run while these jobs execute, but its response cannot be
received until the main microtask checkpoint finishes. The main control also
spends roughly 20 ms from synthetic input start to selection: most of that
initial input dispatch cost belongs to both arms.

The immediate path advances semantic selection by about 3 ms, yet its
click→present p95 still exceeds 4 ms and does not improve consistently at 10
windows. This prototype should not become the default. The next useful
experiment must reduce the frame work caused by an early mailbox drain, or
the activation chrome flush cost, while preserving the same-frame guarantee
and checking the other windows' frame time.

Run the fixture with `bunx agent-browser` on a Skia page with
`?user=WorkerTail&saver=0&welcome=0&renderer=skia`; the repository-pinned
script is `scripts/bench-glyphs-mailbox-interleaved.js`. Set
`globalThis.__glyphsPairedPairs=100` in the page, then pass that script to
`agent-browser eval --stdin`. The aliases and app-table registrations on this
experiment branch supply the three arms.

## Real input correction

The earlier `input→relay` and `input→selection` stages began before a
synthetic pointermove/down/up triplet. A click is delivered on release; the
move/down work and any time the button is held do not measure how long the
release waits for app code. The harness now starts its input clock immediately
before pointerup. The tables above retain their original clock for historical
comparison and must not be interpreted as real release→handler latency.

The separate `bench-real-input-stages-cdp.mjs` driver used raw trusted
`Input.dispatchMouseEvent` press/release commands on the same agent-browser
session, with 10 warmup clicks and 50 measured clicks per renderer. The setup
script wrapped the public router and kernel delivery, and recorded page event
timestamps and handler entry. No synthetic page event was used. Its compressed
per-click vectors are beside the other data.

| Real click stage, p50/p95 | Skia | DOM |
| --- | ---: | ---: |
| Release event timestamp → page capture | 2.61 / 5.13 ms | 0.43 / 9.80 ms |
| Release capture → router entry | 0.03 / 0.04 ms | Native DOM admission runs before document capture |
| Router release entry → kernel press | 1.32 / 3.61 ms | 0.21 / 0.28 ms (native admission) |
| Kernel press → app handler | 0.26 / 0.29 ms | 0.08 / 0.09 ms |
| Release capture → app handler | 1.61 / 3.95 ms | 0.22 / 0.28 ms |
| Release event timestamp → app handler | 4.90 / 6.55 ms | 0.65 / 8.66 ms |

Every sampled event was `isTrusted`. Skia pointerdown routing itself took
6.79/7.78 ms before release; the two CDP commands and that down processing
explain most of the elapsed down→handler interval. Neither renderer held the
release for an animation frame before app code.

## Corrected production-diff experiment

On a fresh branch from main, the candidate combined immediate interactive
relay with one more sequenced-mailbox drain after root observation and before
the first Skia composition. A worker patch ready at that point can paint once
instead of repainting its region after composition. The same 16.7 ms frame
estimate guards the drain; the existing frame-end fallback remains. The
control used the shipped relay and disabled the new drain. Temporary aliases
were used only to measure that production code; every click came from raw
trusted CDP input. The harness used each window's **actual** frame after
desktop clamping and rejected any missing semantic update. Each row is 50
warmup plus 100 measured balanced triplets, ANGLE Metal, DPR 1, 1920×700,
one-minute host load below 10 at the start and end. There were no measured
main long tasks. Times are milliseconds, p50 / p95.

| Windows / run | Shipped added click→present vs main | Candidate added click→present vs main | Shipped total frame | Candidate total frame | Shipped other windows | Candidate other windows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 3, load 6.42→9.79 | +1.81 / +8.45 | +1.63 / +8.09 | 13.11 / 20.71 | 12.70 / 19.59 | 3.72 / 4.87 | 3.51 / 4.34 |
| 3 repeat, load 5.30→4.23 | +2.37 / +5.98 | +2.02 / +6.89 | 10.53 / 19.82 | 10.78 / 18.28 | 2.49 / 4.70 | 2.46 / 3.69 |
| 10, load 7.87→7.04 | +2.47 / +6.32 | −0.16 / +5.18 | 15.55 / 17.68 | 13.36 / 16.01 | 5.62 / 6.42 | 3.77 / 5.25 |
| 10 repeat, load 7.04→5.30 | +2.30 / +6.80 | −0.05 / +5.54 | 15.02 / 20.36 | 12.63 / 14.42 | 5.38 / 6.19 | 3.55 / 4.21 |

The 10-window p95 improves by roughly 1.1–1.3 ms in both runs and the
other-window frame cost falls, but the 3-window p95 changes sign on repeat.
The candidate also misses the ≤4 ms added p95 budget in every corrected run.
A direct 100-pair same-window on/off test, with another window activated
between clicks, found a 2.14 ms median click→present saving from the
mid-frame drain, while the paired p95 was **1.60 ms worse**; 71/100 on
clicks used that drain. Thus the renderer step is useful for median/shared
frame cost but has no repeatable standalone p95 gain. It should stay an
experiment under the PR-only-on-repeatable-p95-win rule.

The activation microtask hypothesis also changes with real input. A
diagnostic wrapper recorded 210 raw-CDP clicks; 175 had two root-flush
microtasks of at least 1 ms **between pointerdown and pointerup**, totalling
4.65 ms median / 5.40 ms p95. No such long root flush ran after release in
that sample. The earlier synthetic probe put down and up in one task, so its
activation microtasks sat ahead of the relay at the same checkpoint. With
real input they finish while the mouse button is held and do not explain a
release→worker tail. This trace changes scheduling overhead and is used for
ordering/attribution, not a latency budget comparison.

The corrected per-click vectors and microtask timeline are compressed in
`docs/experiments/data/worker-tail-immediate/`. They supersede the earlier
budget tables in this file.

## Post-#2095 checks for PR #2097

The candidate shipped for review in [PR #2097](https://github.com/codebutler/pc/pull/2097).
On its head after merging #2095, the same trusted-input harness found an
additional 3-window tail in both worker arms: absolute click→present p95 was
38.04 ms shipped / 37.37 ms candidate in one 100-triplet run, and 37.77 /
37.78 ms in a fresh-session repeat. The main control was 20.82 / 20.81 ms.
The paired added p95 varied by almost 2 ms with no worker-code change. In one
10-window run, worker absolute p95 was 22.22 / 21.88 ms shipped / candidate,
and other-window frame p95 fell 6.39→4.83 ms. One-minute host load at the
start/end was below 10. These diagnostic checks are separate from the four
production-diff runs above; their raw vectors are
`pr-2097-main-{3,3-repeat,10}.json.gz` beside the other data.

## Drain alone after PR review

Review noted the candidate above combined immediate relay with the mid-frame
drain. The split experiment kept immediate relay **off** in both worker arms
and chose mid-frame eligibility once per window at registration. A 100-triplet
interleaved A/B (50 warmup triplets, six orders, trusted CDP input, ANGLE
Metal) gave these absolute click→present and frame p95s in milliseconds:

| Windows / one-minute load start→end | Shipped worker p50/p95 | Drain-only worker p50/p95 | Shipped→drain-only other-window frame p95 | Status |
| --- | ---: | ---: | ---: | --- |
| 3 / 8.79→10.65 | 16.32/36.85 | 17.66/37.22 | 5.36→5.21 | Ending load above quiet limit |
| 3 / 8.55→9.88 | 17.39/37.36 | 18.10/37.67 | 5.26→5.13 | Quiet |
| 10 / 17.82→21.80 | 18.02/23.16 | 18.75/23.60 | 7.59→6.85 | Busy-host diagnostic |
| 10 / 21.02→20.57 | 18.59/22.09 | 19.39/23.01 | 6.68→6.24 | Busy-host diagnostic |

The 10-window drain-only arm has no latency win in either diagnostic repeat;
the 3-window quiet run also regresses p50/p95. The smaller other-window frame
tail is insufficient to ship a worker-latency change. Host contention blocked
quiet 10-window confirmation, so this is a conservative no-ship decision, not
a claim about its best possible quiet-host result. The four raw vectors are
`drain-alone-{3a,3b,10a,10b}.json.gz` here. PR #2097 was closed without
merging. The experiment code remains on
`experiment/worker-midframe-drain-alone`.

## First eligible frame counter

The initial counter treated every `windowBudget` row after selection as an
eligible frame. A row can contain input work but no target paint, so it
reported only 25–55% even for main-thread Glyphs. The corrected passive probe
records `SkiaWidgetRenderer.drawSurface` and the target's
`SkiaTree.paintCached` start/end. The first eligible draw begins after the
semantic update, or contains a target paint that begins after the update. A
busy-host 20-triplet diagnostic (load 39.92→40.75, **not** budget data)
yielded 20/20 first-eligible for main and both worker arms. Main's 20 updates
all preceded draw start; 14 and 18 worker updates occurred during their
presented draw, and the target paint began *after* the update in every such
case. Thus the counter agrees with the main control while excluding input-only
ledger rows and draws that painted before an update. Raw stamps:
`data/worker-tail-immediate/frame-eligibility-paint-check.json.gz`. The earlier
draw-only diagnostic is retained as `frame-eligibility-draw-check.json.gz`.

## Revised #2046 acceptance on shipped main

Exact `origin/main` at `2cf466b80`, Chrome 156 / ANGLE Metal, Apple M1 Pro,
1920×700, DPR 1. The temporary app aliases all use the same Glyphs view;
the two worker aliases are identical shipped workers and the third is main.
Each fresh browser session ran 50 warmup + 100 measured trusted-CDP triplets
at three windows, then opened seven ordinary windows and ran the same 100
triplets again. All six orders were balanced. The probe passively observed
selection, target paint and the presented draw; it made no exact layout read.
One-minute host load was below 10 at both ends and stayed below the 12 abort
threshold at every ten-triplet check. No measured main long tasks occurred.

Revised acceptance: worker added median ≤1.5 ms; worker absolute p95 ≤ main
absolute p95 *in the same run*; first eligible frame ≥95%; other-window frame
charge not increased at ten windows. Times below are milliseconds. Slash-
separated worker values are the two identical worker aliases, not different
production configurations.

| Windows / load start→end | Added p50, workers | Absolute p95, workers / main | First eligible, workers / main | Other-window frame p95, workers / main |
| --- | ---: | ---: | ---: | ---: |
| 3a / 4.99→4.88 | +1.02 / +0.79 | 37.82 / 37.87 / 20.20 | 100 / 100 / 100 | 5.64 / 5.44 / 4.40 |
| 3b / 5.31→5.35 | +0.52 / +0.99 | 37.50 / 37.86 / 20.64 | 100 / 100 / 100 | 5.64 / 5.67 / 4.07 |
| 10a / 5.13→6.10 | +1.66 / +2.07 | 22.63 / 22.78 / 20.80 | 100 / 100 / 100 | 6.66 / 6.75 / 4.59 |
| 10b / 4.91→5.96 | +1.43 / +1.52 | 23.14 / 22.54 / 21.13 | 100 / 100 / 100 | 7.55 / 4.87 / 4.70 |

The absolute-p95 condition fails in every row, by roughly 17 ms at three
windows and 1.4–2.0 ms at ten. The ten-window added-median and other-window
charge conditions also fail in at least one worker alias/run. The first-
eligible condition holds in all rows. The earlier paired-added-p95 gate was
below this harness's variance: even a shipped 3-window arm changed from
+8.45 to +5.98 ms on an unchanged build, and the two current 10-window
control paired p95s are +11.81 and +7.22 ms. Thus paired p95 is reported as
a diagnostic, not used as the revised gate. Glyphs stays worker opt-in and
#2046 remains open. Raw vectors: `accept-main-{3a,3b,10a,10b}.json.gz` here.
