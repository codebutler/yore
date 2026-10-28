# Worker input tail: immediate relay experiment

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
