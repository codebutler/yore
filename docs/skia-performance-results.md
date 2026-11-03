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

> Historical CPU results above used inactive windows. Workload v5 explicitly splits
> active and inactive windows; use that split for current performance decisions.
> The historical before/after comparisons remain valid for the inactive workload.

## Follow-up: placement and complete desktop measurements

The next isolated baseline is commit `36a93c8c8`, with the same v4 measurement
scripts copied into `/tmp/pc-skia-placement-before`. Three interleaved process
pairs (120 samples, 12 warmups) measured a 240-row window moving by two CSS pixels:

| Process | Before median ms | After median ms |
| --- | ---: | ---: |
| 1 | 9.825 | 9.388 |
| 2 | 9.723 | 9.228 |
| 3 | 9.806 | 9.292 |

Median-of-process-medians decreased 5.2%. More decisively, each measured frame
went from one local layout pass to zero; both arms already reused the raster.
This is a placement optimization, not a claim that every pointer drag reuses its
raster. Fractional device-pixel phase changes still repaint for correct sampling.
Tests cover exact cursor queries under a stationary pointer, percent positions,
effect placement, resizing, and zero worker requests during threaded movement.
An advisor also found that editor chrome relied on repainting to refresh its
desktop-relative anchors. A test passed on the baseline and failed after the
placement split. The fix reprojects cached editor chrome in a coalesced microtask,
with tests for reentrant geometry reads/moves and retirement before delivery.

Browser capture now encloses the full desktop draw, including host presentation.
A 1× Sheet scroll sample reported about 7.2 ms median desktop CPU time, including
about 0.15 ms issuing presentation and 0.05 ms synchronizing the cursor. Those
small issue times do not measure the queued GPU work. At a verified 2880×1800
ANGLE Metal backing, another sample reported about 8.5 ms desktop CPU time and
20 ms mean callback arrival intervals. These are diagnostic observations, not
interleaved speedup results or a physical-display FPS guarantee.

We tried discardable backings, copy compositing, omitting the output copy as a
diagnostic control, and layered direct presentation. None established a sufficiently
clear improvement to retain. Direct presentation also changes capture and context
loss behavior. All experimental behavior was removed; the patch and raw traces
remain under `/tmp/pc-skia-perf/` for follow-up. Later runs encountered substantial
unrelated CPU/filesystem activity, so small deltas are inconclusive.

The durable browser tools record actual backing dimensions (DPR emulation alone
initially left a 1× backing), callback arrival times as well as browser timestamps,
warmup exclusion, raw CPU samples, and a marked interval for Chrome trace analysis.
The trace tool now also pairs async reporters and groups their lossless display
ids, distinguishing late main updates from impl-only presentations. Native Metal remains unmeasured here: no verified native FFI library was
available in the checked cache locations. The existing native host already traces
presentation timestamps and admits work only below two in-flight frames.

The retained placement/instrumentation changes matched the original Sheet window
rectangle byte-for-byte at the same 40-pixel scroll offset (721×461 pixels).

## Follow-up: bounded opacity layers

A fresh real-window profile attributed 52.5% of sampled CPU time to restoring
an inactive window's opacity layer. Workloads through v4 never activated their
windows. V5 activates the final window by default; `--inactive` reproduces the
background-window case, and the flag is part of report compatibility checks.
The earlier browser Sheet was active, so its pacing issue is separate.

The painter now supplies conservative subtree bounds for group-opacity and
colour-filter layers when the culling extent index is already needed. It leaves
transformed/animated subtrees unbounded and does not build an index solely for
an opacity layer. Image-filter layers are unchanged. Skia describes these bounds
as an allocation hint; correctness still requires that they contain all painting
([SkCanvas reference](https://api.skia.org/classSkCanvas.html)).

Three interleaved process pairs, 120 samples and 12 warmups, compare identical
v5 harnesses with only this layer change. The window remains 760×520 on a
960×640 CPU surface. Raw reports: `/tmp/pc-skia-perf/opacity-ab/`.

| Process | Before median / p95 ms | After median / p95 ms |
| --- | ---: | ---: |
| 1 | 21.088 / 23.764 | 16.467 / 19.660 |
| 2 | 21.452 / 24.177 | 16.692 / 19.849 |
| 3 | 21.117 / 23.854 | 16.372 / 19.691 |

The median-of-process-medians improves 22.0%, with identical layout, paint and
cache-outcome counts. The active arm varies by +3.0%; it has no root opacity
layer and establishes no active-window improvement. Larger desktops may save
more area, but that GPU effect has not been measured. A median below 16.7 ms is
not a minimum-60-fps guarantee: the inactive CPU p95 remains above that budget.

Pixel oracles compare bounded and unbounded layers at scales 1, 1.5 and 2,
including fractional desktop translation, transformed groups, overflowing
children, shadows/outlines, brightness and regional damage repaint. The
production direct path asserts a bounded inactive root layer. Editor-anchor
tests also cover unrelated sibling layout, hidden editors and missing ancestor
layout while a worker reply is pending.

The inactive browser Sheet window also matches the baseline byte-for-byte over
721×461 pixels after matching pointer hover state. Captures are
`/tmp/pc-skia-perf/opacity-before.png` and `opacity-after.png`.


The original unmarked 2× trace, analyzed over its entire recorded interval rather
than as a warmed benchmark, contains 122 unique display ids (matching its 122
GPU-process SwapBuffers events), 119 mixed main/partial groups and 24 untyped
dropped reporters. Main-update presentation latency has an 86.54 ms median;
impl-only presentation latency has a 66.77 ms median. Observed main-update lag
has median 1 and p95 2 frame sequences. These diagnostic observations justify
investigating both main-thread cost and presentation queueing; they are not a
new controlled speedup measurement. The parser retains exact 64-bit identifiers,
which ordinary JavaScript JSON parsing otherwise rounds into duplicate ids.

## Follow-up: layout after virtualized scroll handlers

`scrollTo` now dispatches its synchronous event before its trailing layout flush.
The widget kernel already commits scroll-handler mutations before returning, so
Sheet replaces its cells before layout places them. A `finally` preserves layout
and repaint invalidation if a handler throws; geometry reads inside a handler
still flush on demand. Plain scrolling, visibility delivery and threaded layouts
retain their synchronous contracts.

Against `ed0ce6f1f`, three interleaved active Sheet pairs changed layout passes
from 2 to 1. Update medians changed 2.764/2.747/2.788 ms →
2.446/2.512/2.632 ms; total-frame median-of-medians changed only −0.4%, within
draw-time variation. This is a work-count and update-phase improvement, not a
whole-frame speedup claim. Reports: `/tmp/pc-skia-perf/scroll-layout-ab/`.
The plain-list benchmark remains one layout per scroll. A native browser wheel
event at the Sheet grid also produces one layout, and the final 721×461 window
pixels match baseline exactly at the same scroll offset.

## Follow-up: plain-text draw cache keys

The active profile made draw-key serialization a meaningful main-thread cost.
The key now stringifies typography without a replacer and appends text verbatim
after an unambiguous NUL separator. Finite width/colour checks and a conservative
`null` scan prevent invalid values from hitting a cached paragraph. Styles that
legitimately contain `null` decline caching; no renderer typography producer was
found to emit those values. Cache borrowing, eviction and lifetime are unchanged.

Three alternating 240-sample process pairs against `a15469c74` produced total
medians 12.164/11.726/11.828 → 11.380/11.424/11.444 ms (−3.4% aggregate).
Every per-frame paragraph-build count matches, not merely the totals. Draw-key
`stringify` self time fell from about 136 to 14 ms in the 240-step profiles;
measure-key serialization remains unchanged. Reports: `/tmp/pc-skia-perf/text-key-ab/`.

Six alternating browser captures used verified 2880×1800 backings, DPR 2, ANGLE
Metal on M1 Pro, 30 warmups and 120 measured frames. Desktop CPU medians were
7.450/7.770/7.135 ms before and 6.985/6.565/6.645 ms after. Main-update lag remained
median 1 / p95 2 frame sequences in every run, with impl-only presentation
latency around 65–68 ms. Dropped-reporter counts varied in both arms. The CPU
saving is retained; this is not a demonstrated presentation-latency improvement.
The next investigation must isolate browser presentation and headless behaviour,
not infer more CPU work from the queueing. Raw browser reports and traces are
`/tmp/pc-skia-perf/browser-text-key-{before,after}-{1,2,3}*`.

At-rest browser Sheet pixels match byte-for-byte across 1442×922 physical pixels
at DPR 2. Cache tests cover raw delimiters, mutated typography, non-finite nested
style values and each colour component, as well as the existing pixel and resource
lifetime oracles.

## Follow-up: desktop glyph filter layers

The presentation queue came from small glyphs in cached desktop pictures. Each
base/inside/overlay layer used an unbounded `saveLayer`; replay on a full desktop
made its filtered input as large as the desktop clip. A cached picture preserves
commands, so these filter passes still ran on every composition. The painter now
bounds each glyph layer to its source rectangle plus one local pixel. The
vendored Skia expands the shadow and halo output beyond that source bound.

The isolation sequence mattered. A plain 2D control at the same physical size
had about 1.9 ms headless feedback latency and 12 ms headed feedback latency.
Minimal direct-WebGL and WebGL-to-2D controls were also much faster than Yore.
Those early GL controls had depth disabled; the durable control now requests the
actual backing's depth/stencil attributes, and captures the negotiated values.
Skipping ordinary icons or box blur did not remove the large scratch targets.
Painting only the window did; replaying only desktop/display-list roots retained
them. Forced picture re-recording exposed the glyph filter layers that a
JavaScript paint census could not see during native picture replay.

A main-thread GL census, normalized by **150 composed frames including warmup**,
showed framebuffer binds fall from about 103 to 69 per frame and 3072×2048 viewport
sets fall from 14 to zero. Total clears stayed near 50, now associated with small
viewports. A viewport is a target-size proxy, not proof of framebuffer attachment
size: `clear` ignores the viewport. Actual buffer uploads were about 113 KB per
frame, with no steady texture uploads or synchronous queries. Counting the whole
Wasm heap supplied to an offset/length overload would have overstated uploads by
orders of magnitude. The one expensive driver query in the first census came
from post-capture metadata; the final census excludes that query.

Three isolated browser pairs compare `67ab40670` with only the glyph-layer change.
Order: AB, BA, AB. Each capture has 30 warmups and 120 measured frames, ANGLE Metal
on M1 Pro, a 1440×900 viewport and a verified 2880×1800 backing. These are Chrome
BeginImplFrame-to-presentation-feedback timings, not GPU timers or photon times.
Headless feedback describes offscreen presentation. No tests or other benchmarks
ran concurrently; unrelated machine contention remains possible.

| Headless 60 Hz pair | Main feedback median, before → after ms | Impl-only feedback median, before → after ms | Dropped intervals, before → after |
| --- | ---: | ---: | ---: |
| 1 | 83.786 → 19.295 | 64.984 → 2.629 | 16 → 0 |
| 2 | 84.139 → 11.557 | 65.273 → absent | 16 → 0 |
| 3 | 83.609 → 19.270 | 64.713 → 2.604 | 15 → 0 |

After pair 2 has no impl-only reporters: all 120 display groups contain only a
complete main update, with observed lag zero. Pairs 1 and 3 have observed lag one,
without dropped intervals. Main rAF work, including the harness update, remains
roughly 8 ms. The improvement is in the GPU/compositor path. The difference
between the two post-fix scheduling states is observed, not attributed here to
a particular Chromium scheduler rule.

| Headed 120 Hz pair | Main feedback median, before → after ms | Impl-only feedback median, before → after ms | Dropped intervals, before → after |
| --- | ---: | ---: | ---: |
| 1 | 94.166 → 27.496 | 77.489 → 19.161 | 124 → 44 |
| 2 | 37.369 → 27.494 | 27.429 → 19.162 | 86 → 1 |
| 3 | 94.158 → 27.611 | 77.133 → 19.162 | 120 → 48 |

Headed captures retain substantial variability, including a 166 ms main-thread
outlier in after pair 1. Capture durations also differ as throughput changes;
dropped-interval counts are not percentages of the 120 main updates. This is a
large queue reduction, not a sustained-120-fps or worst-case-60-fps guarantee.

A post-fix 30-scroll/10-idle pattern had 124 all-only display groups, no dropped
intervals and 11.375 ms median main feedback headless. Headed, it had 73 all-only
and 50 mixed groups, one dropped interval and 27.493 ms median main feedback.
These steps call `scrollTo`; they measure renderer throughput and recovery, not
native input-to-presentation latency. Raw data and traces are under
`/tmp/pc-skia-perf/glyph-{before,after}-{1,2,3}*`, `glyph-headed-*` and
`glyph-*-bursts*`.

The complete 2880×1800 WebGL desktop screenshot is byte-identical to the baseline,
including glyphs, shadows, taskbar and Sheet. Additional desktop screenshots at
real DPR 1 and 1.5, and dark-mode screenshots at DPR 1/1.5/2, also match byte-for-byte.
The original 48-case CPU oracle used a timed warm-up, which did not reliably
exercise settled atlas sprites. Deterministic atlas convergence exposed a real
failure in the warm, rotated 0.25-scale case (up to 31 channel levels). The
bound now applies only under positive scale plus translation; rotation, skew,
perspective and hosts without a matrix query keep unbounded glyph filters.
Display-list replay enforces the same condition, painting directly when a known
replay matrix cannot safely preserve recorded bounds. Hosts without a matrix
query record unbounded filters and retain their display-list cache. Desktop placement and
normal previews remain eligible; window warps operate on raster snapshots.

The revised oracle explicitly tests both fallback images and settled sprites:
112 cases across direct paint and picture playback, fractional origins,
17-degree rotation, scales 0.1/0.25/1/1.5/2, 16/48/128-pixel glyphs and both
themes. Rotated cases assert no bounded layers and byte equality. Atlas changes
are frozen and two unbounded reference draws must match. For bounded cases,
pixels outside the content plus one device pixel remain exact. Interior
quantization is limited to the clip-origin control (hard cap four), with a
one-level interior quantization floor also observed in the plain/tint route,
which is not always reproduced by integer clip shifts. Plain layers are capped at one. Independent
x/y clip phases are tested when the diagonal sample is insufficient. No image-
wide tolerance hides cropped shadow tails.

A final real-WebGL check after the transform guard compared three forced
re-records (unbounded, repeated unbounded, guarded bounds) of the 2880×1800
desktop: both comparisons were byte-identical. A separate 150-frame GL census
still found zero 3072×2048 viewport sets or clears and 69.05 framebuffer binds
per frame. These are pixel/operation checks, not instrumented timing claims.

## Glyphs cold population: job budget and atlas convergence

The first capture separated two delays. Numeric tile-mask requests did not begin
until about 583 ms after open. Earlier mask requests belonged to named toolbar
icons, not tiles. Building the grid, first layout and hydration preceded those
requests. Once requested, 214 tile masks consumed about 17 ms of synchronous
recording work but finished around 1.43 s: the four-jobs-per-rAF ceiling, rather
than the six-millisecond slice budget, limited throughput.

The queue now permits up to 32 jobs in a two-millisecond synchronous slice, with
at least one job making progress. Async completion is measured separately.
Atlas pages also converge after one shared 200 ms quiet period. Previously,
snapshots depended on an unrelated later repaint; the faster queue exposed a
window that could remain on source-image fallback indefinitely. The quiet pass
snapshots dirty pages before requesting a frame from each affected owner.
Fully clipped mask draws neither prepare nor sample atlas variants. Source
prefetch still completes for the hydration buffer. Without that last guard, the
convergence record prepared 60 offscreen sprites and caused a second full record.

Final captures use fresh headed Chrome 156 sessions, ANGLE Metal on M1 Pro,
1440×900 CSS pixels, real DPR 2 and a 2880×1800 backing. Companion traces report
an 8,333 µs interval (120 Hz); these are not physical-60-Hz measurements. Each
session reloads with identical diagnostics, waits for app registration and then
five seconds for desktop boot to settle. No trace, profiler, other benchmark or
test ran during scoring. The source/HTTP cache is fresh per browser session;
server and OS caches are not flushed. Both arms use the same diagnostic queue
implementation; the baseline retains the old 4-job/6-ms defaults and no atlas
convergence change. Captures a7/d6, a8/d7 and a9/d8 are interleaved baseline/after.

Every capture requests 216 numeric masks and observes 156 visible masks. Times
below end at a CPU-presented desktop frame, not physical display feedback.

| Pair | First icons, before → after ms | Viewport complete, before → after ms | Request-to-viewport tail, before → after ms |
| --- | ---: | ---: | ---: |
| 1 | 603.5 → 590.4 | 1238.0 → 678.8 | 699.6 → 158.6 |
| 2 | 579.6 → 580.7 | 1219.9 → 655.7 | 706.5 → 137.4 |
| 3 | 648.7 → 591.7 | 1287.2 → 675.2 | 720.3 → 151.1 |

Viewport completion improves about 45–48%; the post-request tail improves about
77–81%. First-paint latency is substantially unchanged. Average source queue wait
in the first two pairs falls from 396/391 ms to 24/25 ms. All 216 prefetched sources
still finish. After-arm slice p95 is 1.64–1.96 ms, maximum 2.005–2.015 ms: the budget
can overrun by one synchronous job. Renderer-frame p95 within population increases
from 4.28–4.68 ms to 5.75–6.20 ms as batches get larger and the number of small
population frames falls. Maximum renderer frame remains about 27–29 ms. The
initial app-side long tasks, roughly 70 and 85 ms, remain.

Each after run has one atlas-convergence window record, at 874–895 ms, costing
35.0–37.9 ms. The baseline also records during later atlas changes, but its timing
is incidental (the paired captures have records around 1.34–1.39 s costing
41.9–44.2 ms). A deliberate 35–38 ms record is still a hitch, not a claim of minimum
60 fps. Initial grid construction and reducing this full-record transition are
the next measured work items. Continuous additions postpone convergence by design.

Settled screenshots require matching atlas routes. Scrolling the actual grid
away and back warms the baseline. Two baseline runs differ by at most two channel
levels on 33 window pixels; baseline versus after differs by the same maximum on
about 90 pixels. Atlas insertion order changes with arrival timing. Within each
after run, natural convergence and the additional warm scroll-back are
byte-identical. These are small edge variations already present between baseline
runs, not a whole-image byte-equality claim. Raw captures and images are in
`/tmp/pc-skia-perf/queue-{a7,a8,a9,d6,d7,d8}*`. Earlier a1/b1, traced pairs and c*
experiments are diagnostic only and are excluded from this table.

A separate functional capture scrolled during population and then stopped at
360, 720 and 0 CSS pixels, with `yore.skia.damageVerify=1`. Ten verified damage
repaints matched a full repaint exactly (maximum delta zero), with no browser
errors. The already-warmed 360-pixel stop drew 169/169 masks through the atlas and
created no snapshots. The new 720-pixel stop took six snapshots and recorded at
38, 212 and 433 ms after the scroll; returning to zero took four snapshots and
recorded at 32 and 265 ms. These include the immediate scroll record and later
resource transitions. Damage verification adds work, so their durations are not
performance scores. The count shows that post-scroll resource changes can still
cause multiple records, despite cold-open convergence now taking one. This
remains a follow-up, not a claim that every gesture has one settling record.

The identical baseline verification sequence recorded only once immediately
after each stop (15, 33 and 26 ms), and still drew 71, 1900 and 50 masks through
the source fallback across those intervals. The after run drew 0, 605 and 76
fallback masks respectively (`drawHits - atlasHits`). Thus the later post-stop
records are introduced by deterministic convergence; they must not be described
as unchanged baseline behavior. They trade incidental/incomplete atlas uptake
for an explicit transition. Reducing those transitions to bounded damage remains
necessary work toward consistent interaction frame budgets.

A final unpaired check after the transform guard (`queue-d9`) presented all
156 visible tiles at 815.8 ms, with the first request later at 653.3 ms and
first painted tile at 721.9 ms. The post-request tail remained 162.6 ms; all
216 sources completed. This check is not substituted into the three pairs:
the initial-open pipeline still varies. Natural convergence versus scroll-back
was byte-identical in the Glyphs window. Against `a9`'s settled window, 72 pixels
differed by at most one channel level, within the measured atlas-packing noise.

## Layout worker preload — 2026-11-01

The next delay precedes all tile-mask requests. A startup trace found grid
construction, worker startup (module loading, CanvasKit and fonts), placement
of 5,495 scene nodes, and main-thread visibility/hydration. Initial worker
startup partly overlaps other work; its full traced duration is not the
preload's predicted saving. A separate outlier held the old window picture
for eight frames, then synchronously laid out the scene for 148 ms. That
fallback is a separate renderer-policy issue, not evidence of preload speed.

The browser Skia desktop now initializes one pooled layout worker in an idle
callback after its first actual presentation. No scene is mounted by the
preload. The existing font-revision messages still precede layout. An unused
worker stays available until host teardown; after first attach/detach the
ordinary 30-second pool reaper applies. DOM/native hosts and layout mode
`off` do not preload. If an idle callback never runs, initialization remains
on demand.

Three fresh-session pairs, AB/BA/AB, used the same committed mask capture on
baseline `ed9bb52d1` and the preload candidate. Both arms reloaded with the same
diagnostic flags and waited five seconds after boot. Warm network/OS caches,
Chrome 156, headed Apple M1 Pro ANGLE Metal, 1440×900 CSS, DPR 2, measured
8.33 ms callback interval (120 Hz). This is not a headed 60 Hz result. No
test suite or profiler ran during the pairs. This remains a shared machine;
one-minute load averages at run start were 8.3–9.7.

| Pair | First request, before → after (ms) | First painted icon (ms) | Visible grid complete (ms) |
| --- | ---: | ---: | ---: |
| 1 | 594.8 → 451.6 | 664.9 → 579.0 | 769.8 → 616.5 |
| 2 | 586.3 → 453.2 | 659.2 → 584.6 | 752.8 → 642.7 |
| 3 | 592.8 → 443.3 | 666.5 → 575.0 | 755.9 → 629.5 |

All six runs requested 216 sources and painted all 156 visible tiles. Each
had two layout requests, two deltas, no dropped delta and no synchronous
settle. Worker layout was 161.6–163.1 ms before and 165.7–169.5 ms after;
round-trip time fell from 402.5–407.6 to 247.1–251.5 ms. The work did not get
smaller or faster: startup moved before the open. The candidate had one
worker before open, reused worker 0, and logged only one initialization.

Boot's first CPU-presented frame ended at 3,857–3,885 ms before and
3,889–3,915 ms after; maximum boot CPU-frame duration was 86.5–92.1 and
88.2–89.0 ms respectively. These are not boot-to-interactive or input latency
measurements. Both new static imports were already in the renderer's module
graph. The preload callback runs after the first presentation.

The complete Glyphs window was inspected: filter, all-set count 2,477,
category sidebar, visible icon grid, scrollbar and status bar. Settled
baseline-to-baseline screenshots differed by at most two channel levels on
106/109 pixels. Before/after pairs differed by at most 2/1/1 on 120/59/42
pixels, confined to icon edges, consistent with the existing atlas insertion
order variation. These are not byte-identical screenshots.

On a separate idle page, `measureUserAgentSpecificMemory()` attributed
7,574,433 bytes (7.2 MiB) of JavaScript memory to the single preloaded worker.
Ending the unused worker removed that attribution; total reported memory
fell from 140,881,926 to 132,621,337 bytes (7.9 MiB). Shared/window accounting
also moved during collection. This API result is not an OS resident-memory
or complete native/Wasm allocation measurement: it does not establish the
resident cost of CanvasKit's linear memory, compiled code or native objects.
It neither confirms nor refutes the earlier approximately 50 MB estimate
for a worker with a mounted large scene. The worker retains its copied fonts
for the session if no large window ever uses it; the page keeps its own font
buffers too.

A separate instrumented boot timed the preload idle callback at 1.07 ms.
The worker's `loaded` message later triggered the `init` post: copying
3,730,840 distinct font-buffer bytes took 1.49 ms on main. Neither operation
overlapped an observed long task. That boot did contain unrelated long tasks
before and after these operations; it is not evidence of a stall-free boot,
nor a low-core-count hardware result. The diagnostic wrapper changes timing
and was absent from all six scoring runs.

Reproduce with `scripts/renderer/capture-glyphs-startup.py`; the raw pairs,
console evidence and screenshots are `/tmp/pc-skia-perf/preload-{a1,b1,b2,a2,a3,b3}*`.
The earlier scratch prewarm experiment is not substituted into this table.
The remaining startup costs are node construction, full worker placement,
and hydration. The eight-frame bulk hold can still expire before a warm
worker answers; preload does not repair that occasional main-thread stall.

## Bulk-layout hold — 2026-11-01

The earlier outlier was reproduced by letting the empty Glyphs window record
before releasing its manifest, then delaying the first layout post by 300 ms.
A presentation heartbeat keeps exercising the hold. With the old policy the
cached picture lasted eight frames, about 67 ms on this 120 Hz display, before
the renderer duplicated the worker's layout on main and rejected its answer.

The replacement holds while a request for the latest inputs is outstanding,
with limits of two replies that still leave layout stale and one second total.
Worker failure and exact reads retain synchronous fallback. Live video/canvas
surfaces bypass holding. The cap remains a policy bound for unresponsive work;
it is not evidence that large layouts are always fast.

One matched controlled pair used baseline `c68e295a7` and the candidate,
fresh headed Chrome sessions, 1440×900 CSS pixels, DPR 2 and ANGLE Metal on
Apple M1 Pro. Both had the preloaded worker. These instrumented, artificially
delayed runs prove the branch change; they are not startup speed scores.

| Controlled reproduction | Before | After |
| --- | ---: | ---: |
| Main-thread layout settles | 1 | 0 |
| Rejected worker replies | 1 | 0 |
| Accepted worker replies | 1 | 2 |
| Requests | 2 | 2 |
| Initial worker layout | 221.6 ms | 223.7 ms |
| Largest observed paint | 171.4 ms | 41.8 ms |
| Observed long tasks | 95, 234, 50 ms | 105, 105 ms |

The two after requests cover the initial scene and later hydration; neither
answer is discarded. Construction and hydration still block main, so this is
removal of the duplicate-layout stall, not a long-task-free open. A preceding
diagnostic reproduction showed the same settle/rejection disappear, but had
different viewport dimensions and is excluded from the matched comparison.

Both final screenshots contain the filter, all 2,477-entry sidebar total and
categories, filled first viewport, scrollbar and status bar. The same window
crop differs by at most 2/channel on 104 pixels, consistent with the previously
measured settled atlas-order variation; it is not byte-identical. The unit
oracle compares the completed worker render with a fresh synchronous render,
and verifies the cached pixels stay intact during the wait. Tests also cover
successful replies beyond eight presentations, failure, exact reads, live
surfaces, disposal, independent repeated episodes, accepted-but-stale replies
and a one-second cap under simulated 60/120 Hz clocks. The browser run is
headed **120 Hz only**.

Artifacts: `/tmp/pc-skia-perf/hold-{a1,b1}.{json,png}`, generated by
`capture-glyphs-startup.py --bulk-hold`. Input continues to use the existing
scene/layout rules during the hold; cached visual feedback can now remain
stale for up to one second. Continuous bulk changes can still exhaust the
reply limit and settle synchronously. Reducing the 5,495-node initial build
and layout, and coalescing post-scroll atlas convergence, remain separate work.

Validation: all four repository gates passed; the full sharded suite reported
14,091 passes, 114 skips and zero failures. The 17 targeted threaded-window
tests passed, including an exact pixel comparison rerun after its nonempty
readback assertion was added. The Python driver also passed compilation.

## Real-key filtering attribution — 2026-11-01

The first valid real-input trace used a passive subscription instead of polling
the 240-frame ring. Seven keydowns produced seven presented `KEY_PRESSED`
reporters and seven non-presented releases. On the headed 120 Hz M1 Pro / Metal
DPR 2 setup, search-field feedback was 23.3–34.4 ms, median 25.8 ms. Pairing was
complete, with 48 unique display frames and median inferred update lag one.
This is an instrumented diagnostic, **not a performance score**: the exploratory
driver included a screenshot readback during its idle gap. The durable driver
now takes both screenshots outside the marked interval and separates optional
verbose attribution from ordinary capture.

Clearing `arrow` replaced 315 scene nodes with 5,495. Applying that structural
patch took 27 ms; a further 211 ms elapsed before a CPU-presented non-held
paint of the root. This is a delay between events, not a 211 ms draw. It excludes
the preceding key/debounce interval and does not establish when all replacement
masks reached the display. Typing was slow enough for the 120 ms debounce to
fire between keys; it does not represent rapid typing that coalesces to one
filter change. The trace contained long tasks of 53, 74 and 55 ms.

Two subsequent attribution captures saved the console with longer stacks.
The explicit search-focus shortcut, issued after opening and before capture,
forced a 107–115 ms synchronous layout through the kernel's `#revealFocus`
exact geometry read. This is a focus cost, not a startup measurement. During
filtering, one run had no extra settles; another had a 30 ms settle for a
3,629-node scene. Its log explicitly reports the existing two-stale-reply limit
at 80 ms, not a missing pending request or a failed `canHold` condition. Earlier
captures saw two extra settles. The limit is working as designed under repeated
bulk changes; no new hold-policy change follows from this measurement.

Skipping the focus measurement was considered and rejected: toolbar defaults
clip their children, and checking stale overflow before the exact read would
not preserve reveal semantics. Reducing the number of realized tiles through
the toolkit's virtual grid is the next app/toolkit item. Generic asynchronous
focus reveal would be a separate behavior change if other large apps justify it.

The profiler exporter was also a measurement trap: its rounded uint64 ids
reported hundreds of updates on only a few displays. Those presentation/lag
figures are discarded. Standard trace start/stop preserves exact ids and the
summary now rejects known corruption signatures. Artifact prefixes under
`/tmp/pc-skia-perf/`: `glyphs-filter-trace` (valid exploratory trace),
`glyphs-filter-settles` and `glyphs-filter-callers` (branch attribution),
`glyphs-filter-current` and `glyphs-filter-keys` (lossy exports, not scoring).

The finalized driver was then verified with verbose attribution disabled and
both screenshots outside the capture. The `glyphs-filter-final` run recorded
seven named/code-checked keydowns, seven presented key reporters at 20.8–31.6 ms
(median 29.1), and seven non-presented releases. All reporter/event/stage pairs
were complete. The measured interval was 8.333 ms; actual letter spacing was
141–165 ms. There were 40 display frames. Clearing the filter took 25.7 ms in
structural apply and another 212.6 ms to the next non-held CPU paint, confirming
the deferred-work finding. The clear phase contained 67 and 55 ms long tasks;
the typing phase's largest renderer frame was 45.6 ms. This single traced run
establishes the protocol and a baseline, not a statistical performance gate.
Both post-capture screenshots were inspected: search/clear state, sidebar and
counts, complete filtered arrow set (including emoji), full first viewport
after clear, scrollbar and status bar all render.

This final trace also corrected the corruption guard: exact **negative** ids
are legitimate. It contained 651 distinct large signed identities. The guard
now tests float64 lattice alignment across a population rather than the sign;
fixtures cover the rounded exports, exact signed ids and mixed alignment.
The v3 and v4 presentation outputs match field-for-field on the earlier valid
66 MB trace; v4 additionally pairs 22 input stage names. Full repository gates
passed (14,092 tests, 114 skips, zero failures), along with the focused capture
and trace tests. No focus or hold semantics changed in this instrumentation stage.

## Glyphs: realize the viewport, then present the live window

The next stage replaces Glyphs' full `each()` grid with public `TileGrid`.
`TileGrid` and `IconGrid` share the extracted tile-window controller and
`uniformWindow`; IconGrid keeps its selection, marquee, drag retention and
measured-row behavior. TileGrid has fixed dimensions, keyed content requests,
pixel overscan, and model-index reveal. Glyphs keeps its own selection and
styling, fixed 32 px tracks, 4 px gaps, 8 px inset and 200 px prefetch margin.
Content outside the window is disposed; overlapping tiles survive scrolling.
This is windowing, not a new pool that rebinds arbitrary content to different ids.

The default 640×540 Glyphs window falls from **5,495 to 757 scene nodes**.
A real wheel capture reached 1,009 nodes with both overscan margins populated.
It no longer escalates to a layout worker at those sizes. The initial structural
apply in the filter captures went directly from 34 to 757 nodes, without a
second column-correction bulk insert. Requests for visible resources precede
overscan requests; whole extra rows account for 228 mask requests versus 216.

Fresh sessions, headed Chrome 156 / Metal on M1 Pro, DPR 2, 1440×900 viewport,
120 Hz panel. Baseline is `3b1e21025`; the candidate combines windowing and the
animation-completion repair below. No tests or profiles ran during scoring.
Three startup pairs (BA, AB, BA), five-second desktop idle before opening:

| Pair | First mask request, before → after (ms) | Visible grid CPU-painted (ms) | Last mask ready (ms) |
| --- | --- | --- | --- |
| 1 | 468 → 88 | 658 → 563 | 691 → 234 |
| 2 | 395 → 93 | 1283 → 568 | 530 → 253 |
| 3 | 437 → 94 | 611 → 564 | 635 → 258 |

Baseline worker layout was 150–181 ms; candidate Glyphs had no threaded layout.
Cold opening still has a 64–66 ms main-thread long task (baseline had two
77–89 ms tasks, plus one later 57 ms task). Maximum renderer frame was
28–29 ms after versus 40–57 ms before. This is not a stall-free startup claim.

The first windowed run exposed a presentation bug: masks were ready at 365 ms,
but first painted at 1238 ms. Reveal effects paint a snapshot; the final effect
frame still used it, and ending the animation requested no live frame. The
next unrelated timer finally painted the grid. The baseline's second run hit
the same race. Effect completion now requests one live frame. A regression test
changes content after capture and verifies that the completed effect requests
and paints it without input or a timer. The normal opening animation now limits
first visible grid completion to about 565 ms; mask readiness is earlier.

A single `--realize-all` diagnostic keeps the TileGrid structure but sets
overscan to encompass the model. Its scene grew to 7,973 nodes, escalated,
settled synchronously once and completed the viewport at 3,625 ms; not every
mask had settled within the capture. This is an intentionally overloaded
control, not another score: changing placement alone is not the source of the
win, and the extra placement wrappers make realizing everything more expensive.

Three slow-stress filter pairs, with screenshots and logging outside scoring:

| Pair | Clear structural apply (ms), before → after | Apply end → next non-held CPU paint (ms) | Capture maximum renderer frame (ms) |
| --- | --- | --- | --- |
| 1 | 27.6 → 13.3 | 223.1 → 12.6 | 39.3 → 12.9 |
| 2 | 26.1 → 16.4 | 216.8 → 14.2 | 52.3 → 11.7 |
| 3 | 26.4 → 14.2 | 224.3 → 13.7 | 43.6 → 11.3 |

The candidate had no long tasks during these captures; baseline had two or
three per capture. Actual letter spacing was about 150–200 ms, so the unchanged
120 ms debounce could fire between letters. Presented key latency medians
were 21.7/25.7/25.7 ms before and 29.8/32.5/28.4 ms after: the large improvement
is deferred grid work, not a demonstrated improvement in slow-typing field
feedback. Display dropped intervals remained 48/52/42 before and 42/28/37 after
on this 120 Hz panel. This does not establish minimum 60 fps.

One faster-typing pair uses acknowledged CDP key events at a requested 70 ms
cadence (candidate actual spacing 69–72 ms; baseline 38–104 ms, all below the
debounce). Each coalesced to one filter rebuild. Presented key latency median /
p95 was 52.9 / 87.8 ms before and 24.2 / 31.8 ms after, seven presented keys in
each arm. Clear-all long tasks were 65/53 ms before and absent after. It is one
pair, not a distribution across runs.

One wheel pair connects the input driver before opening, then sends twenty
120 px steps at 50 ms spacing and twenty back after a pause. Forty page wheel
events were observed. Candidate first wheel arrived 219 ms after capture start,
while population was ongoing. Renderer-frame p95 was 20.7 → 11.0 ms during
open/forward scrolling, and 26.3 → 9.7 ms on the return. The candidate had one
78 ms opening task and no return-scroll long tasks; baseline had 80/216/82 ms
opening tasks. Presented wheel-event latency p95 was 99.4 → 75.8 ms (33 and 27
presented reporters respectively; termination-only reporters are excluded).
Dropped intervals were 155 → 84. All ten interaction traces had zero incomplete
presentation reporters and input events. These results retain browser input
and presentation cost; a faster painter is not proof of low display latency.

Correctness: the real Skia oracle matches the old fixed auto-fill grid exactly
at widths 120/132/156/320, scales 1/1.5/2, and scroll offsets 0/37/365, including
scroll extents. A separate case filters a deeply scrolled grid and verifies
clamping and pixels. Unit coverage includes viewport-first resource requests,
owned reactive scopes, distant reveal, overlapping tile reuse, disposal, and
geometry validation, plus existing IconGrid drag/selection/navigation coverage.
Settled browser Glyphs window crops differed by at most 1/channel on 42 pixels
at startup, 54 filtered, and 92 after clearing, within the already documented
atlas-order class. Filer's parity window was byte-identical; the file picker
had at most 1/channel on 23 pixels. All screenshots were inspected for complete
chrome, content, sidebars, controls, scrollbars and status areas.

At real DPR 1.5, separate headed functional comparisons were byte-identical
inside the window for selection/hover, End and Home navigation, an awkward
541 × 421 resize, dark theme, and a settled close/reopen. Both arms reported
no browser errors. Reopen screenshots waited for completion; they do not
measure startup and do not claim a park/unpark test.

Validation finished with lint, format, and type checks passing, and 14,122
passing / 114 skipped / zero failing tests across all four suite shards. A
final range correction accounts for the fixed grid inset at zero overscan;
all 34 focused grid tests then passed, including the partial-row regression
and the pixel oracle now running with zero overscan.

A final unpaired wheel verification after that correction still realized at
most 1,009 nodes, captured all 40 wheel inputs, and had zero incomplete trace
reporters/events. CPU-frame p95 was 11.2 ms forward and 10.2 ms returning, with
one 78 ms opening task and no return-phase long task. It retained 91 dropped
display intervals at 120 Hz; this is verification, not an additional A/B pair.

DOM validation used the same DPR-1.5 selection, End/Home, resize, theme and
close/reopen sequence, with complete content and no browser errors. It is
not pixel-identical: the previous auto-sized tiles measured 32 × 33⅓ px
(the 24 px glyph, 8 px padding and two ⅔ px borders set an automatic minimum).
TileGrid enforces the authored 32 × 32 px contract, matching Skia and making
DOM rows slightly denser. The column count and selection behavior are retained.

### Glyphs: budget request startup as well as mask recording

A CPU attribution capture of the remaining cold-open task found a 79.6 ms
main-thread task containing 77.5 ms of microtasks. Sampled inclusive attribution
put 24.9 ms under `readAsset` (including 14.3 ms in `fetch`) and 23.2 ms under
scene layout; these overlap their parent callback and are not additive benchmark
scores. The 228 mask requests were asynchronous, but starting their fetches was
synchronous work inside scene apply. A separate-queue diagnostic removed that
fetch burst from the callback: the profiled task became 53.9 ms, with layout
unchanged at 23.2 ms. Three unprofiled diagnostic pairs then removed the baseline
65–67 ms long task without delaying the completed visible grid.

Production uses the existing 2 ms / 32-job mask queue for **read starts, source
recording, atlas fills and restores together**, rather than giving reads an
additional budget. Pending/cache hits still share their original promise;
completed source hits do not enqueue another read. Reads awaiting the network
do not occupy the synchronous slice, and a disposed cache skips reads that
have not started. Hosts without an animation-frame clock yield with a zero-delay
task; a browser whose clock stalls retains the 50 ms fallback.

Three interleaved headed 120 Hz Metal DPR-2 production pairs against `6fc7687fe`
(BA, AB, BA; fresh session and five-second idle as before):

| Pair | Cold-open long task, before → after | Visible grid CPU-painted (ms) | Last resource ready (ms) |
| --- | --- | --- | --- |
| 1 | 69 ms → none ≥50 ms | 572 → 568 | 261 → 270 |
| 2 | 67 ms → none ≥50 ms | 565 → 580 | 273 → 336 |
| 3 | 67 ms → none ≥50 ms | 567 → 575 | 260 → 358 |

All three settled window crops were byte-identical. Each candidate started 227
uncached reads for 228 requested masks and painted all 156 visible masks. Read
startup consumed 18.6–20.0 ms total, now spread across slices; maximum shared
slice duration was 2.08–2.61 ms (the time check permits one job of overshoot).
This is a responsiveness tradeoff: resource completion can be later, while the
opening effect still limits visible completion. It is not a faster-network claim.
Boot first-CPU-frame timestamps varied in both directions and maximum boot CPU
frames remained 76–86 ms; this stage does not establish stall-free desktop boot.

One real-wheel-during-open pair also removed its 75 ms opening task, with all
40 input events observed in each arm. CPU-frame p95 changed from 11.95 to
10.60 ms forward and 8.84 to 9.50 ms returning. Presented wheel median/p95 was
52.1/68.5 → 52.4/63.8 ms; dropped intervals 80 → 57 at 120 Hz, with zero
incomplete reporters/events. This single pair shows the opening stall removed,
not a meaningful change to the roughly 52 ms median browser presentation path.

Validation: lint, formatting and type checks passed. The full sharded rerun
passed 14,127 tests with 114 skipped and zero failures; the CPU-profile extractor
also passed its three focused tests. The first suite attempt stopped on a Wren
worker test that observed output before its block-settled notification. That
test passed in isolation on both this branch and the unchanged baseline, and
passed in the complete rerun; no Wren code or assertion was changed.

### Recheck direct browser presentation after removing the GPU queue

The earlier direct-presentation experiment preceded the glyph-layer and loading
fixes. A fresh check uses Chrome 156, headed M1 Pro/ANGLE Metal, actual DPR 2,
2880×1800 backing and the 120 Hz panel. The standalone GL controls negotiate
identical attributes (alpha, depth, stencil and preserved drawing buffer on;
antialiasing off). Three fresh-session pairs alternate copy/direct, direct/copy,
copy/direct, with 30 warmup and 120 measured draws and standard trace export.

| Pair | Copy main feedback median (ms) | Direct main feedback median (ms) | Dropped intervals, copy / direct |
| --- | ---: | ---: | ---: |
| 1 | 19.247 | 11.578 | 0 / 0 |
| 2 | 18.816 | 11.510 | 0 / 0 |
| 3 | 18.759 | 19.136 | 0 / 0 |

The direct control saves approximately one interval in two pairs, but not the
third. CPU issue times are only 0.10–0.14 ms for copy and 0.025–0.060 ms for direct.
This does not establish a mandatory extra vsync for the copy topology.

A diagnostic then exposes the real desktop's existing GL backing as a visible
browser layer and omits its drawImage into the 2D input canvas (the first probe still clears
that transparent canvas on each presentation). It preserves
input routing and painting but intentionally does **not** implement desktop
capture; it is a page-local probe, not a production option. Both arms perform
the same two viewport resizes before capture. Three real-wheel-during-open
pairs alternate direct/copy, copy/direct, direct/copy on the same build.

| Pair | Wheel median, copy → direct (ms) | Wheel p95, copy → direct (ms) | Main feedback median, copy → direct (ms) | Dropped intervals, copy → direct |
| --- | ---: | ---: | ---: | ---: |
| 1 | 53.534 → 47.231 | 58.497 → 56.383 | 28.733 → 28.755 | 69 → 65 |
| 2 | 51.833 → 50.448 | 61.571 → 66.771 | 29.152 → 28.285 | 63 → 63 |
| 3 | 52.197 → 47.733 | 60.496 → 67.272 | 29.089 → 28.621 | 65 → 60 |

All six runs observed 40 wheel inputs, 1,740 mask set calls, at most 1,009 scene
nodes, no long tasks and no incomplete presentation/input reporters. Each
direct run observed exactly two replacement backings and omitted 104–107 copies.
Presented wheel reporter counts were 23–28 per run; these are not all dispatched
events. Renderer frame p95 remained approximately 9–11 ms in both arms. Settled
window crops differed by at most 2/channel on 39, 72 and 83 pixels, within the
previously observed atlas-order class, not byte-exact parity.

The first probe alone does not justify a production presentation change. Median
input feedback improves modestly, but p95 worsens in two pairs and frame
feedback/drops barely change. Artifacts: `presentation-{copy,direct}{1,2,3}*` and
`topology-{copy,direct}{1,2,3}*` under `/tmp/pc-skia-perf/`.

Local review then identified the remaining clear of the transparent input canvas
as another possible compositor update. Probe version 2 skips both clear and copy;
three additional pairs alternate copy/direct, direct/copy, copy/direct. Counters
verify two replacement backings and 107–127 matched omitted clears/copies.

| Pair | Wheel median, copy → direct (ms) | Wheel p95, copy → direct (ms) | Main feedback median, copy → direct (ms) | Dropped intervals, copy → direct |
| --- | ---: | ---: | ---: | ---: |
| 1 | 49.408 → 48.369 | 61.459 → 58.482 | 28.795 → 27.511 | 61 → 61 |
| 2 | 53.779 → 49.610 | 60.920 → 59.999 | 28.576 → 28.535 | 69 → 65 |
| 3 | 51.822 → 46.970 | 60.214 → 56.314 | 28.446 → 27.963 | 61 → 60 |

The return-scroll phase, after opening, also improves wheel median feedback:
48.568/52.429/51.117 → 46.801/48.811/45.661 ms. Its main feedback remains
35.4–35.8 ms, with 19/25/20 → 20/22/20 dropped intervals. Phase boundaries use
the capture's page-clock offsets mapped to the trace's start mark; reporter
selection remains by termination. Counts are small (15–19 presented wheel
reporters per return phase), and phase p95 is often the maximum.

All six version-2 runs again observe 40 inputs and 1,740 mask set calls, no long
tasks and no incomplete reporters/events. Settled window crops differ by at most
1, 2 and 2/channel on 60, 71 and 106 pixels. Raw captures use the prefix
`topology2-{copy,direct}{1,2,3}`. The refined probe establishes a modest latency
benefit; it does not remove the frame pacing problem or prove a fixed extra
vsync in the copy path. No production mode is retained: capture, context-loss
and software-fallback behavior would still need implementation and validation.
Full-window recording costs remain the higher-impact next target.

Across the first three normal-copy captures, compose median/p95 was 2.715/8.715 ms,
submit 0.930/1.665 ms, and copy issue 0.085/0.105 ms. Frames associated with a
window `recorded` outcome (86 samples) took 8.827 ms median / 17.500 ms p95,
versus 4.030/6.730 ms for `damaged` (53) and 2.037/3.660 ms for `reused` (20).
Those are whole-frame durations grouped by the window's outcome, not isolated
record costs; opening-effect frames need not have a window picture outcome.
The next attribution should explain why scrolling causes those full records
before changing raster policy.

Validation: all four gates passed, including 14,127 tests / 114 skipped / zero
failures. A recurring unrelated Wren test race was fixed separately: wait for
the final output newline and the early block's leave before checking completion.
Its assertions remain unchanged; both VM variants passed 30 repetitions each
and then the full suite. The final diagnostic-only clear hook also passes lint,
format checking and the six real-browser runs above; no production code changed.


## Retained tile placement during scrolling

Full-record attribution used `capture-glyphs-wheel.py --attribution`, which stores
bounded damage-decision logs alongside the capture. These are diagnostic runs,
not latency scores. The normal path recorded the Glyphs window 27 times; only
four records followed an atlas change. Scrolling increments the global paint
revision, so most scroll records bypass scene-damage calculation.

Changing only the scroller's final invalidation to `invalidateNode(id)` still
produced 27 records. It exposed two conservative fallbacks: 217–253 changed
nodes exceed the 128-node damage limit, and the spacer's raw paint extent is
7,468 pixels tall even though its ancestor clips it to the viewport. The
one-line experiment was reverted. Neither threshold was widened.

A separate `--profile` capture then attributed the return-scroll phase. Of
2,656 ms sampled on the main thread, 2,015 ms was idle and 101 ms was unattributed
browser/V8 program time. Wheel handling accounted for about 221 ms, including
207 ms beneath `scrollTo`; drawing accounted for about 200 ms. Within scrolling,
layout accounted for 95 ms, kernel patch flushing 53 ms, and tile-window rendering
50 ms, including 29 ms reapplying tile geometry. Inclusive values overlap and
must not be added. These are statistical attribution, not wall-clock scores.
Profiler exports are used only for CPU attribution, never presentation-id joins.

The narrower candidate compares each tile's authored pixel position and size
before calling its setters. Retained tiles keep their content coordinates while
scrolling; equal setters previously still queued layout patches and invalidated
tooltips. Checking the actual authored state, rather than a cached last value,
also preserves correction of a caller-modified tile size. Both TileGrid and
IconGrid use the same placement controller. Tests cover no patches for retained
geometry, resize/reflow, changed tile size, and restoring externally changed
content dimensions. The existing navigation, held-tile and raster tests pass.

Attribution artifacts: `record-attribution1*`, `record-node-attribution1*`, and
`record-cpu1*` under `/tmp/pc-skia-perf/`.


Three unprofiled pairs used headed Chrome/Metal at actual DPR 2 and 120 Hz,
in before/after, after/before, before/after order. The two arms differ only in
`tile-window.ts`; both retain the same disabled diagnostic code. Each used a
fresh session, normal copy presentation, 40 real wheel inputs, 1,740 mask set
calls, no long tasks and zero incomplete presentation/input reporters.

| Pair | Whole-capture wheel median before → after (ms) | Whole-capture wheel p95 (ms) | Dropped intervals | Return-scroll median (ms) | Return-scroll p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 49.847 → 49.683 | 58.474 → 67.276 | 62 → 53 | 48.402 → 48.292 | 57.998 → 53.846 |
| 2 | 52.201 → 46.444 | 67.030 → 60.005 | 60 → 53 | 52.177 → 46.210 | 68.967 → 53.403 |
| 3 | 48.333 → 47.439 | 64.371 → 59.964 | 62 → 54 | 47.453 → 46.414 | 63.708 → 54.920 |

Return-scroll main feedback stayed about 36 ms. Its renderer-frame median stayed
about 8 ms, while p95 moved 9.460/10.330/9.735 → 9.200/9.755/9.495 ms. Full records
in that phase stayed 17/17/17 → 16/17/17. Return-scroll presented wheel counts
were only 16–19 per run, so p95 is often the maximum. Whole-capture p95 worsened
in pair 1; this is not a claim of uniformly improved latency or smooth 120 Hz.

The separate candidate CPU profile supports the intended mechanism: sampled
`TileWindow.#place` fell 29.33 → 4.63 ms; `scrollTo` fell 207.40 → 175.03 ms.
Layout stayed 95.13 → 94.75 ms, while draw-frame attribution was 199.58 → 209.43 ms.
The optimization removes redundant setters and patches, not the layout or paint
work needed for new rows. Inclusive values overlap; these are one attribution
run per arm, separate from the three scoring pairs.

Settled window crops differed by at most 2/channel on 104, 99 and 81 pixels,
within the previously measured atlas-order variation. The before/after windows
were inspected: title, search field, sidebar counts, complete visible grid,
scrollbar and status bar remain present and aligned. Artifacts use
`place-{before,after}{1,2,3}*` and `place-after-cpu*` under `/tmp/pc-skia-perf/`.

Validation: lint, format checking, type checking and the full four-shard test
suite all passed. The focused placement/navigation/damage/cache run passed
35 tests; the full suite also includes the byte-exact grid-versus-auto-fill
oracle at scales 1/1.5/2, four widths and three offsets. Python compilation and
`git diff --check` passed. No production raster-cache or presentation policy
change is retained in this stage.


## Scroll offsets and synchronous style visits (reverted experiment)

`SkiaTree` includes scroll offsets in the external-input key alongside image
sizes and document extents. A wheel step therefore disables the synchronous
layout's sparse style pass. A candidate separated offsets into `scrollInputs`
while still forcing geometry projection and scrollbar updates. Simply removing
offsets from the style key failed the regression: the boxes did not move.

With the geometry guard, 33 focused layout/threaded/grid tests passed. A
4,015-node scroll matched fresh layout at fractional offsets and on return to
zero, while visiting no unchanged styles. The mixed-window oracle compared 320
changes per case, including nested scrolling, images, structural changes and
resize. This established correctness for the experiment, not a pacing benefit.

Three fresh headed Chrome/Metal pairs at DPR 2 and 120 Hz gave mixed results:

| Pair | Whole-capture wheel median before → candidate (ms) | Wheel p95 (ms) | Dropped intervals | Return-scroll median (ms) | Return-scroll p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 47.411 → 50.848 | 57.073 → 68.652 | 80 → 55 | 47.384 → 50.848 | 57.073 → 68.652 |
| 2 | 50.807 → 49.695 | 57.679 → 58.262 | 49 → 48 | 50.741 → 49.695 | 52.155 → 58.018 |
| 3 | 47.123 → 47.659 | 57.574 → 57.416 | 53 → 51 | 45.996 → 45.385 | 52.960 → 54.997 |

Every run used 40 wheel inputs, 1,740 mask requests and at most 1,009 scene nodes;
all presentation/input summaries had zero incomplete reporters. Baseline 1
included an unexplained 151 ms long task near capture start and a 150 ms renderer
frame. It remains in the results; its drop reduction is not attributed to the
candidate. Return-scroll main feedback stayed near 36 ms.

Separate CPU profiles attributed 94.20 → 86.39 ms to synchronous layout and
181.03 → 169.34 ms to `scrollTo` over the whole return phase. These overlapping,
sampled totals are not per-frame savings. Settled window crops differed by at
most 2/2/1 channel levels on 121/137/32 pixels; baseline-to-baseline differences
were at most 2 on 98/111 pixels. The amplitude matches the existing atlas-order
variation, while the changed-pixel counts are not identical.

The production candidate and its additional API were reverted: the small CPU
reduction did not produce a consistent pacing improvement. Artifacts are
`scroll-style-{before,after}{1,2,3}*`, separate `scroll-style-*-cpu*` profiles and
`scroll-style-experiment.patch` under `/tmp/pc-skia-perf/`. The focused tests passed
for the candidate; full gates were not run for code that was then removed.


A subsequent Bun-only geometry-read probe performed one `bounds()` and two
`contentBounds()` calls on each of 1,000 already-laid-out boxes, 200 times per
sample after warm-up. Seven samples took 25.59–31.79 ms each (0.128–0.159 ms per
1,000-box pass). This is an isolated local probe, not browser timing or evidence
that a cache improves presentation. No geometry cache was added. The scratch
probe is `/tmp/pc-skia-perf/yoga-read-bench.ts`.


## Skip fully transparent border painting

Glyphs tiles reserve a rounded border for hover and selection. Their ordinary
border resolves to zero opacity, but the painter still allocated native paints
and constructed rounded border geometry. `SkiaPainter` now checks the effective
side colors before doing that work. It retains the authored border widths for
layout, padding, background geometry and overflow clipping. Opaque side
overrides still paint, and four transparent overrides still suppress an opaque
base. Theme tokens, inherited colors, adaptive colors and mixes are resolved at
paint time; no color cache or app-specific branch is involved.

Three pairs used the same fresh headed Chrome 156 / Metal / DPR 2 / 120 Hz
wheel protocol, ordered before/after, after/before, before/after. Each arm had
40 real wheel inputs, 1,740 mask
requests, at most 1,009 scene nodes, no long tasks, and zero incomplete
presentation/input reporters. Both arms used the normal copy presentation.

| Pair | Full-painted return-frame compose median before → after (ms) | Compose p95 (ms) | Whole-capture wheel median (ms) | Wheel p95 (ms) | Dropped intervals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 6.567 → 6.205 | 8.040 → 7.810 | 51.623 → 47.021 | 58.744 → 57.916 | 49 → 44 |
| 2 | 6.515 → 5.905 | 9.380 → 7.660 | 50.918 → 49.348 | 58.536 → 57.429 | 49 → 43 |
| 3 | 7.260 → 5.713 | 8.745 → 7.860 | 51.588 → 46.522 | 60.319 → 59.134 | 51 → 53 |

The compose selection is explicitly desktop frames in the return-scroll phase
where the window outcome was `recorded` or `direct`: 22/21/21 frames before and
21/23/22 after. Reused frames vary substantially between runs (one baseline had
29 in that phase), so a whole-phase CPU median does not isolate painting cost.
The input figures remain whole-capture results, including population. Presented
wheel counts were 22–28 despite 40 dispatched inputs; Chrome coalesces input.
Return-only wheel p95 was 58.744/58.545/60.319 → 54.935/57.557/68.897 ms, so the
third return tail worsened. Drops also worsened in the third whole capture.
This is reduced painting cost, not smooth 120 Hz or uniformly improved latency.

Separate CPU profiles, restricted to full-painted return frames, attributed
17.258 → 3.328 ms to `#borders` across 23 → 22 frames: about 0.750 → 0.151 ms per
such frame. Whole painter attribution was 6.368 → 5.153 ms per full-painted
frame. These are sampled, inclusive attribution numbers from one profile per
arm, not additional timing scores; the entire painter reduction is not claimed
as border work. Scoring captures ran without CPU profiling or damage logging.

Settled window crops differed by at most 2/2/1 channel levels on 117/69/12 pixels.
Baseline-to-baseline comparisons differed by at most 2 on 111/84 pixels, matching
the existing atlas-order variation in magnitude. Both screenshots were inspected:
title, search, sidebar counts, visible grid, scrollbar and status bar remain
complete and aligned. No change to the atlas or raster-cache policy was needed.

The regression test first failed on the old implementation's extra border paint.
It now proves no border paint allocation while content insets remain 3 px and
pixels match the no-border reference, covering solid/dashed/dotted borders,
resolved transparent colors, and transparent per-side overrides of an opaque
base. A separate opaque-side case prevents skipping a visible override. The
focused painter/corner/grid/damage suite passed 49 tests and 5,124 assertions.
The existing grid pixel oracle covers scales 1/1.5/2, four widths and three
scroll positions. Lint, format checking, type checking and the full four-shard
test suite all passed: 14,130 passed, 114 skipped, zero failures.
`git diff --check` also passed.

Artifacts: `border-{before,after}{1,2,3}*`, `border-*-cpu*`, and
`border-profile-frames.txt` under `/tmp/pc-skia-perf/`. The profile exporter is used
only for CPU samples; presentation joins use the lossless standard trace path.

## Headless 60 Hz Glyphs wheel score after the border change

Three fresh sessions ran the unchanged production renderer at `d55cc0c6c`, with
the wheel driver's new `--headless` option. Chrome 156 reported Metal on the
Apple M1 Pro, DPR 2, a 1440×900 viewport and 2880×1800 GPU backing. Every scheduler
interval was 16.666 ms. These are **headless feedback results, not physical 60 Hz
display measurements**; the earlier headed 120 Hz results remain separate.
Scoring used standard traces, normal copy presentation, no damage logging, no
CPU profiler and no concurrent test runs. All three captures had 40 real wheel
inputs, zero long tasks, no visibility changes, and zero incomplete input or
presentation reporters.

| Run | Opening display frames / dropped intervals | Return display frames / dropped intervals | Return CPU median / p95 (ms) | Return presented wheel median / p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 58 / 2 | 27 / 0 | 8.280 / 10.430 | 39.793 / 58.151 |
| 2 | 56 / 2 | 26 / 0 | 8.705 / 11.265 | 51.022 / 56.355 |
| 3 | 55 / 3 | 28 / 0 | 8.315 / 9.950 | 41.895 / 58.056 |

Opening includes forward scrolling while resources populate, followed by the
settle wait. Its largest renderer frame was 31.755/33.220/28.935 ms. All dropped
intervals occurred in that phase. Return scrolling had 22 full-painted window
frames in each run; their desktop compose medians were 6.680/7.210/6.825 ms and
p95s 8.805/9.325/8.285 ms. The remaining return frames were accounted separately,
so cheap reuse does not stand in for painting speed. The table's CPU numbers
include every renderer frame in the phase.

Chrome reported 16/16/18 presented wheel events on return, versus 20 dispatched
ticks, and 9/9/7 during opening. Coalesced events remain in termination counts but
are excluded from the new `presentationStagesMs` breakdown. For return inputs,
stage medians were:

| Stage | Run 1 (ms) | Run 2 (ms) | Run 3 (ms) |
| --- | ---: | ---: | ---: |
| Generation → browser main | 1.928 | 13.434 | 3.063 |
| Renderer compositor → main | 15.414 | 14.343 | 14.840 |
| Renderer main processing | 9.816 | 10.335 | 9.859 |
| Renderer main finished → commit | 9.390 | 9.390 | 9.070 |
| Submit display tree → presentation feedback | 3.082 | 3.186 | 3.263 |

These are separately summarized spans, not additive medians or a causal proof
about Chrome scheduling. They locate the remaining latency before GPU/display
submission; the large GPU queue seen before bounded glyph layers is not the
shape of these runs. Steady return scrolling has no measured dropped intervals,
but opening still drops and the input tail remains 56–58 ms. This does not
establish a general smooth-60-Hz result, nor cover ordinary workloads outside
Glyphs or native Metal presentation.

The reusable trace summary now accepts the matching interaction capture and
emits phase-specific renderer, presentation, scheduler and input results.
It maps clocks using the common marks, checks duration agreement, and preserves
the existing whole-capture presentation/scheduler/span results field for field
on the first saved trace. Tests cover phase boundaries, mismatched captures and
presented versus non-presented stages for the same input type. Screenshots after
capture show the complete title, search, set counts, grid, scrollbar and status
bar. Artifacts are `score60-glyphs{1,2,3}*` under `/tmp/pc-skia-perf/`.

Validation passed: lint, formatting, type checking, the full four-shard suite
(14,130 passed, 114 skipped, zero failed), and the separate renderer-tooling suite
(35 passed, zero failed). `git diff --check` also passed.

## Sheet: a second real-wheel workload

The shared window-wheel driver opens a normal Sheet document containing 100 rows
and 10 columns (1,000 cells), waits two seconds, then sends 20 wheel ticks of
60 CSS px forward and 20 back at a 50 ms target cadence. Both phases include the
following settle wait. Actual offsets prove 1,200 px travelled each way and 40
scroll changes on the same scroller in every accepted run. The document is
opened through the file service; its renderer and widget behavior are unchanged.

An initial exploratory run used a larger document and 120 px ticks. Sheet's
scroll geometry still has 100 rows: travel stopped at 1,878 px, so eight ticks
did not move anything. That run (`sheet60-1`) is excluded. The driver now rejects
settled captures that do not travel their full requested distance, and a test
reproduces this exact clamp. Coalesced changes remain valid when total travel
matches, and movement on unrelated scrollers cannot satisfy the guard.

All six accepted captures used fresh Chrome 156 / Metal sessions on the M1 Pro,
DPR 2, 1440×900 viewport and 2880×1800 GPU backing, with normal copy presentation.
There were no long tasks, visibility changes or incomplete presentation/input
reporters. No CPU profiling, damage logging or tests ran alongside scoring.
Headless intervals were uniformly 16.666 ms; headed intervals were 8.333 ms on
the physical 120 Hz panel. These environments are reported separately.

| Environment / run | Forward display frames / dropped intervals | Return display frames / dropped intervals | Forward CPU median / p95 (ms) | Return CPU median / p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Headless 60 Hz / 1 | 22 / 0 | 23 / 0 | 7.765 / 9.610 | 7.005 / 8.375 |
| Headless 60 Hz / 2 | 21 / 0 | 22 / 0 | 8.000 / 8.755 | 7.295 / 8.485 |
| Headless 60 Hz / 3 | 21 / 0 | 23 / 0 | 7.470 / 9.445 | 7.250 / 8.845 |
| Headed 120 Hz / 1 | 22 / 2 | 23 / 0 | 7.700 / 9.810 | 7.025 / 8.165 |
| Headed 120 Hz / 2 | 22 / 2 | 23 / 0 | 7.485 / 8.805 | 7.055 / 8.120 |
| Headed 120 Hz / 3 | 22 / 1 | 23 / 0 | 7.445 / 9.645 | 7.265 / 7.880 |

| Environment / run | Forward presented wheel median / p95 (ms) | Return presented wheel median / p95 (ms) |
| --- | ---: | ---: |
| Headless 60 Hz / 1 | 41.928 / 44.918 | 46.449 / 48.451 |
| Headless 60 Hz / 2 | 48.533 / 57.368 | 44.247 / 46.615 |
| Headless 60 Hz / 3 | 48.771 / 59.117 | 39.378 / 42.319 |
| Headed 120 Hz / 1 | 44.435 / 53.153 | 36.776 / 42.854 |
| Headed 120 Hz / 2 | 43.941 / 52.252 | 43.774 / 52.114 |
| Headed 120 Hz / 3 | 37.479 / 51.084 | 39.798 / 47.309 |

Headless had 19–20 presented wheel events per phase; headed had 20 each. In the
headed return phases, median renderer-main processing was 3.802–3.994 ms, waiting
from renderer compositor to main was 7.710–8.005 ms, waiting from main completion
to commit was 7.370–7.674 ms, and submission to presentation feedback was
15.335–16.043 ms. These stage medians are not additive. Drawing and input
processing spans can overlap; do not sum them into a fictitious frame budget.

This broadens the evidence beyond Glyphs: this Sheet gesture has clean headless
60 Hz pacing and mostly clean headed 120 Hz pacing, while input latency remains
variable. It is not a matched causal comparison against Glyphs (different
content, window geometry and wheel delta), a physical 60 Hz result, or a claim
about continuous high-rate flings. Artifacts are `sheet60-valid{1,2,3}*` and
`sheet120-{1,2,3}*` under `/tmp/pc-skia-perf/`.

### Sustained input, with delivery verified

The 50 ms gesture above requests only 20 inputs per second. A follow-up used
120 ticks of 10 px at a 16.667 ms target interval, retaining the same 1,200 px
distance. Its first run (`sheet60-stream1`) actually delivered only 30 Hz:
serial CDP acknowledgements waited about two headless display intervals. That
run is not a 60 Hz input score. The dispatcher now optionally permits two
outstanding commands, still bounded and fully acknowledged before a phase ends.
The default remains one. Phase summaries report actual delivered input cadence.

Three fresh sessions in each environment then delivered 120 events per phase,
all 240 scroll movements, and exactly 1,200 px each way. Average delivered rates
were 59.500–60.013 Hz headless and 59.691–60.046 Hz headed. There were no long
tasks or incomplete presentation/input reporters. This is a sustained input
workload at approximately 60 Hz on either a headless 60 Hz schedule or the
physical 120 Hz display; it is not 120 Hz input or a physical 60 Hz display test.

| Environment / run | Forward / return display frames | Forward / return dropped intervals | Forward / return CPU p95 (ms) | Forward / return presented wheel p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Headless / 1 | 120 / 121 | 0 / 0 | 7.515 / 6.880 | 35.850 / 35.956 |
| Headless / 2 | 121 / 122 | 0 / 0 | 7.350 / 6.250 | 44.947 / 33.817 |
| Headless / 3 | 120 / 122 | 0 / 0 | 7.165 / 6.380 | 45.332 / 44.104 |
| Headed / 1 | 120 / 122 | 1 / 0 | 6.990 / 6.440 | 42.548 / 42.426 |
| Headed / 2 | 121 / 122 | 1 / 0 | 6.955 / 6.835 | 44.762 / 39.218 |
| Headed / 3 | 121 / 122 | 1 / 0 | 6.925 / 6.350 | 42.026 / 42.760 |

Each phase has 117–118 presented wheel reporters out of 120 delivered events;
coalescing is retained in the termination counts. The worst individual input
latency was 62.640 ms headless and 50.896 ms headed, so the p95 is not a maximum
bound. Display counts include the settle wait; do not divide them by the whole
phase duration to calculate active scrolling FPS. The input rate uses the first
and last delivered event timestamps inside each phase.

A single Glyphs pilot with the same distance and input protocol delivered
59.475/59.996 Hz, all 240 movements, no long tasks and zero reported dropped
intervals. Its forward/return CPU p95 was 8.190/6.860 ms, but presented wheel
p95 was 64.212/64.998 ms. Only 99/115 input events had presentation feedback,
with 111/120 display frames in the phases. This is exploratory, not a repeated
acceptance result. Its median generation-to-browser-main stage was 22.328/24.005
ms; that delay must be separated from renderer work with an equivalent
standalone input control before choosing another production change.

A separate slow-input Sheet CPU profile attributed 161.233 ms to desktop draw
frames, 112.373 ms to painter traversal and 70.619 ms to `scrollTo` across the
entire return phase. Scene-layout flush accounted for 42.711 ms, border painting
20.507 ms and garbage collection 20.002 ms. These are overlapping sampled totals,
deduplicated per function within a sample, not per-frame costs or proof that any
one proposed optimization will improve pacing. It did not run alongside scores.

Artifacts: `sheet{60,120}-pipeline{1,2,3}*`, `glyphs60-pipeline*`,
`sheet-profile*`, and `glyphs-driver-check*` under `/tmp/pc-skia-perf/`. The legacy
Glyphs command was exercised successfully through the compatibility entry
point. The complete Sheet grid, selection, toolbar, formula bar, headers,
scrollbars and 1,000-cell status were inspected after return scrolling.

Validation: lint, formatting and type checking passed; the full suite passed
14,130 tests with 114 skips and no failures. The separate renderer-tooling suite
passed 36 tests, including full-travel validation and measured input cadence.
Both Python entry points passed syntax checks, and `git diff --check` passed.

## Passive canvas wheel control

The next control removes the toolkit, CanvasKit, layout and desktop scheduler.
It listens for real pixel-wheel events, accumulates their offset, and requests
one rAF only when input dirties the canvas. The three existing drawing modes
remain: 2D, WebGL copied into 2D, and direct WebGL. This is input-driven painting,
not native compositor scrolling. No production renderer behavior changed.

Nine fresh headless sessions used the same 1,440×900 viewport, real DPR 2,
2,880×1,800 backing and M1 Pro ANGLE Metal renderer as the desktop captures.
Order was 2D/copy/direct, direct/copy/2D, then 2D/copy/direct. Both GL arms used
matching context attributes, including `preserveDrawingBuffer: true`. Each
phase requested 120 events × 10 px, 16.667 ms target spacing, two outstanding
CDP commands. All runs delivered 240 events and painted offset 1,200 before
returning to 0; observed rates were 59.013–60.043 Hz. The trace schedule was
headless 60 Hz, not a physical 60 Hz display.

| Mode / run | Forward / return draws | Forward / return draw-call CPU p95 (ms) | Forward / return presented wheel p95 (ms) |
| --- | ---: | ---: | ---: |
| 2D / 1 | 120 / 120 | 0.015 / 0.015 | 34.433 / 22.825 |
| 2D / 2 | 120 / 119 | 0.055 / 0.015 | 28.365 / 35.172 |
| 2D / 3 | 120 / 119 | 0.015 / 0.015 | 27.371 / 34.701 |
| GL copy / 1 | 119 / 110 | 0.090 / 0.095 | 35.927 / 35.764 |
| GL copy / 2 | 120 / 120 | 0.100 / 0.095 | 29.700 / 33.219 |
| GL copy / 3 | 120 / 110 | 0.095 / 0.090 | 35.338 / 35.697 |
| GL direct / 1 | 120 / 120 | 0.035 / 0.030 | 30.849 / 27.429 |
| GL direct / 2 | 120 / 120 | 0.040 / 0.030 | 33.916 / 23.861 |
| GL direct / 3 | 120 / 115 | 0.040 / 0.035 | 35.295 / 35.516 |

Every phase had zero reported dropped intervals, long tasks and incomplete
presentation/input reporters. There were 110–120 presented wheel events per
phase: accumulated inputs can share a draw, so zero drops does not mean a
distinct displayed frame for every input. The pre-mark warm paint can also
present inside the first phase. Draw-call CPU time measures command
issuance, not asynchronous GPU execution. Phase durations include the 1.2 s
settle wait; they are not a denominator for active scrolling FPS.

For presented inputs, median generation-to-browser-main ranged from 2.328 to
16.698 ms across phases despite nearly empty handlers. Compositor-to-main was
15.757–16.081 ms, main processing 0.080–0.099 ms. Copy mode's submit-to-feedback
median was 0.782–0.835 ms versus direct mode's 0.289–0.332 ms. These headless
controls do not show a whole extra interval from the copy. Their input p95
tops out at 35.927 ms, below the prior Glyphs pilot's roughly 65 ms. Thus browser
input scheduling contributes measurable, phase-dependent delay, but this
control does not explain away the desktop's remaining tail. These are separate
runs, not a matched desktop/control A/B; stage medians must not be subtracted
or added to assign a causal share. A controlled CPU-work sweep is the next way
to test whether desktop frame cost alone reproduces that tail.

Artifacts: `control-wheel60-{2d,gl-copy,gl-direct}{1,2,3}*` under
`/tmp/pc-skia-perf/`. Each mode's settled screenshot was inspected: a complete
background and its expected marker at the returned origin. The original
continuous-rAF control remains available and was smoke-tested separately.

Validation: lint, formatting and type checking passed. The full suite passed
14,130 tests with 114 skips and no failures; the renderer-tooling suite passed
37 tests. Python syntax, all nine trace/capture phase joins, empty browser error
logs and `git diff --check` passed.

## Wheel-handler cost, update cadence, and duplicate layout reads

The passive control now accepts independent work targets in the wheel handler
and before the rAF draw. Actual elapsed work is recorded. An exploratory
headless GL-copy sweep at 0/4/8/12 ms before drawing had forward/return wheel
p95 of 34.288/35.676, 33.643/32.377, 32.897/43.679 and 47.357/37.993 ms. A pilot
with 4 ms in the handler and 8 ms before drawing measured 46.777/35.992 ms.
These are single exploratory runs, not repeated acceptance results.

Three fresh Glyphs/control pairs then compared the settled grid with an 8 ms
draw-work control, alternating Glyphs/control, control/Glyphs, Glyphs/control.
All used 120 × 10 px per direction, a 16.667 ms target, two outstanding inputs,
headless Chrome 156, ANGLE Metal, real DPR 2 and the same 2,880×1,800 backing.
Travel was complete in every run. The Glyphs forward-wheel tail repeated:

| Pair | Glyphs forward / return wheel p95 (ms) | Control forward / return wheel p95 (ms) | Glyphs forward / return active display rate (Hz) | Control forward / return active display rate (Hz) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 65.577 / 40.936 | 39.947 / 43.944 | 48.062 / 59.955 | 60.064 / 59.000 |
| 2 | 67.289 / 52.282 | 34.707 / 34.692 | 48.541 / 55.985 | 60.063 / 59.489 |
| 3 | 64.666 / 45.498 | 43.848 / 43.488 | 46.979 / 58.546 | 59.502 / 59.510 |

The active rate counts unique display reporter terminations between the first
and last input arrival. It excludes the settle wait but retains a latency-sized
edge bias. CPU draw-start gap p95 was 32.380–33.600 ms for Glyphs forward versus
18.150–18.475 ms for the controls. These are not presentation-gap measurements.
Delivered input stayed at 59.474–60.064 Hz. All phases still reported zero
dropped intervals and median inferred update lag zero: neither statistic alone
proves smooth 60 Hz updates. The earlier possible one-frame-lag explanation
does not describe these runs.

Glyphs' presented forward inputs spent a median 6.759–6.886 ms in renderer-main
processing, in addition to CPU draw medians of 7.040–7.235 ms. Return processing
was lower at 4.242–5.117 ms. Three controls with 7 ms in each handler plus 8 ms
before drawing reproduced the broad symptom without the toolkit: forward/return
wheel p95 was 61.870/60.742, 61.990/59.784 and 61.736/61.888 ms, while active
display rate ranged from 46.358 to 55.014 Hz. Their delivered rate also softened
to 58.023–59.515 Hz, which limits an exact comparison. All work targets were
met, travel completed, and there were no long tasks or incomplete reporters.
This establishes that combined input and drawing work can produce the tail;
it does not assign every millisecond of the real app to one cause or model its
GPU commands, allocation and resource jobs. Draw time alone was an incomplete
budget.

A separate Glyphs forward CPU profile attributed 551.515 ms to `scrollTo`,
330.224 ms to scene-layout flush, and 242.655 ms to scroll-offset reconciliation
over the full phase. These sampled inclusive totals overlap. Inside layout,
`lay` accounted for 114.683 ms, including 75.021 ms in its `contentOf` helper.
Reading the code found a concrete duplication: a moved node with unchanged
style read its content bounds for the reuse check, then read them again for
projection. Both content reads also fetched the border box already read by
the caller. Each content read crosses the Yoga Wasm boundary for border and
padding values.

The change reuses the current pass's border and content boxes. It introduces
no cross-pass cache and changes no layout inputs. A 1,000-row scroll fixture
kept every border/content rectangle byte-identical, with border-box reads
3,000 → 1,000, content-box reads 2,000 → 1,000, and one layout pass in both arms.
Existing layout tests now also check content projection after scrolling and
content bounds after padding/border removal.

Three separate browser pairs compared the isolated `b25fa6879` baseline with
only the two production layout files changed. Order was AB, BA, AB; driver,
profiler and passive capture sources were identical. All completed 240 inputs
and the full travel, with no reported drops or long tasks.

| Pair | Forward main-input median, before → after (ms) | Forward active display rate, before → after (Hz) | Forward wheel p95, before → after (ms) | Return wheel p95, before → after (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 6.024 → 5.585 | 52.439 → 50.902 | 59.743 → 64.894 | 44.746 → 47.348 |
| 2 | 6.079 → 5.664 | 51.979 → 53.011 | 60.618 → 60.946 | 46.736 → 45.685 |
| 3 | 6.250 → 5.572 | 51.970 → 51.515 | 62.241 → 62.864 | 47.319 → 46.731 |

The input CPU saving is consistent; pacing and latency remain mixed. Keep the
small elimination of redundant native reads, but do not call it a smoothness
fix. A separate after-profile put scene-layout flush at 265.759 ms and `lay` at
48.739 ms, supporting the mechanism without turning sampled totals into frame
timings. All three complete desktop screenshots are byte-identical across the
A/B, including the grid, sidebar counts, search field, scrollbars, status bar,
window chrome and taskbar. Forward scrolling still falls short of consistent
60 Hz updates; remaining synchronous layout/reconciliation and painting costs
are the next budget to reduce.

Artifacts under `/tmp/pc-skia-perf/`: `control-work60-*`,
`control-split60-*`, `work-pair60-*`, `work-glyphs-forward-profile*`,
`bounds-{before,after}{1,2,3}*`, `bounds-after-profile*`, `bounds-count-*`.
The layout-only fixtures passed 66 tests before browser scoring. The active
interval and measured-work summaries are covered by the renderer-tooling suite.
Final lint, formatting, typecheck and full test gates passed: 14,130 tests,
114 skips, no failures. The renderer-tooling suite passed 37 tests. All three
before/after screenshot comparisons and `git diff --check` passed.

## First traversal versus revisiting rows; atlas miss-policy experiment

The wheel driver now supports a validated `--warm-travel` prelude: traverse the
same range and return, using real input, before the capture marks. Three fresh
session pairs compared the normal settled first traversal with this prelude,
in first/warm, warm/first, first/warm order. Both arms ran the same production
revision (`1480b4adf`) and driver. The environment remained headless Chrome 156,
Metal, real DPR 2, 2,880×1,800 backing, with 120 × 10 px ticks each way and two
outstanding commands. Every warm-up and scored gesture completed its full
1,200 px travel in both directions.

| Pair | Forward active display rate, first → warm (Hz) | Forward wheel p95, first → warm (ms) | Forward CPU draw p95, first → warm (ms) | Forward main-input median, first → warm (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 50.519 → 59.981 | 64.034 → 44.051 | 8.085 → 6.080 | 5.940 → 3.386 |
| 2 | 53.511 → 60.033 | 59.070 → 46.852 | 8.285 → 6.115 | 5.720 → 3.788 |
| 3 | 52.910 → 59.961 | 61.279 → 36.216 | 8.135 → 5.965 | 5.721 → 3.505 |

Delivered input ranged from 59.501 to 60.033 Hz. All phases had zero reported
drops, long tasks and incomplete reporters. Return rates were 59.501–59.518 Hz
in the first arms and 57.956–60.023 Hz in the warm arms: the forward result does
not establish consistently smooth presentation for every phase or display.

The new `maskSamples` boundary counters show exactly 389 source reads and 389
vector builds during each first forward traversal, versus zero during every
warm traversal. Both arms still evicted 12 atlas pages per forward gesture.
Fallback draws were 5,239/5,606/5,515 first versus 3,867/3,880/3,855 warm. A warm
source cache is therefore not a fully resident atlas. This prelude also warms
execution paths and changes resource history; the whole timing difference
cannot be assigned to source loading alone.

A separate warm CPU profile attributed 228.802 ms to scene-layout flush and
414.267 ms to `scrollTo`, versus 265.759 and 486.836 ms in the earlier first-pass
profile. These inclusive sampled totals overlap and are not paired wall-clock
scores. The first profile had 71 mask-job callbacks totaling 81.302 ms during
the forward phase; the warm profile had 22 totaling 11.870 ms. In the first,
45 callbacks began within 0.5 ms after a renderer draw ended, 18 ended within
0.5 ms before a draw began, and eight met neither condition. The remaining
question is their effect on the browser's frame commit, not simply whether
they precede the renderer's own draw. Task placement needs its own experiment.

The profiles also showed more full window raster recordings during first
traversal. The existing policy resets consecutive misses on an atlas change,
even if layout changes simultaneously. An experimental policy reset only for
atlas-only changes (ignoring the owner's paint notification), while counting
concurrent non-atlas changes toward direct painting. Its regression test failed
on the baseline, passed on the candidate, and verified return to cached reuse
after changes stopped. The cache/damage suites passed 13 tests.

Three isolated baseline/candidate browser pairs, in AB/BA/AB order, did not
justify retaining that policy:

| Pair | Forward full recordings, before → candidate | Forward active display rate (Hz) | Forward wheel p95 (ms) | Forward CPU draw p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 33 → 4 | 53.904 → 54.434 | 59.278 → 52.853 | 7.970 → 7.925 |
| 2 | 27 → 7 | 52.031 → 51.993 | 55.658 → 64.567 | 8.035 → 8.245 |
| 3 | 44 → 17 | 51.011 → 48.945 | 52.456 → 67.603 | 8.280 → 8.300 |

All six runs completed their travel; all three complete desktop screenshot
pairs were byte-identical. Recordings fell, but pacing and latency did not
improve consistently. **The production policy and its experimental test were
reverted.** The patch remains an experiment artifact, not a shipped change.

The first/warm screenshots show the same complete grid, sidebar counts, search,
scrollbars, status and window chrome. Their window crops differ by at most
2/channel on 91 pixels in each pair, consistent with the established atlas-order
variation. Pair 3 also has 224 changed pixels outside the window in the clock;
do not describe its full desktop as a 2-level comparison.

Artifacts: `warm-range-{first,warm}{1,2,3}*`, `warm-range-profile*`,
`atlas-misses-{before,after}{1,2,3}*`, `atlas-misses-candidate.patch`, and
`warm-and-atlas-pixels.txt`, under `/tmp/pc-skia-perf/`. The retained changes are
the warm-traversal control, mask-counter observations and this evidence.
After reverting the experiment, lint, formatting, typecheck and the full suite
passed (14,130 tests, 114 skips, zero failures), along with all 37 renderer-tooling
tests. Python syntax, rejection of warm-up without `--settled`, the twelve
trace/capture joins, empty browser error logs and `git diff --check` passed.

## Yielding the rendering opportunity before mask preparation

The mask queue still admits at most 32 jobs or 2 ms of synchronous work per
slice, with one-job overshoot and a 50 ms stalled-clock fallback. Its browser
rAF callback now posts a zero-delay task instead of draining the queue inside
the callback. Even a slice after the renderer's own draw previously ran before
the browser could finish that rendering opportunity. This changes scheduling,
not the amount of icon work or the drawing algorithm. Hosts without rAF keep
their existing task scheduling.

Three headless before/after pairs used the same first-traversal wheel workload
as above, in AB/BA/AB order: Chrome 156, Metal, DPR 2, 2,880×1,800 backing,
120 × 10 px ticks each way at a target 60 Hz, two outstanding input commands.
The baseline was `1480b4adf`; `0be17a97a` adds tooling and documentation only.
The candidate differed in the queue scheduler. Optional diagnostic draw hooks
were disabled in all scored runs.

| Pair | Forward active display rate (Hz), before → after | Forward presented-wheel p95 (ms) | Forward CPU draw p95 (ms) | Return presented-wheel p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 51.443 → 59.030 | 63.436 → 49.035 | 8.010 → 7.895 | 47.419 → 38.791 |
| 2 | 53.455 → 54.021 | 54.238 → 49.585 | 8.105 → 8.155 | 42.644 → 47.003 |
| 3 | 52.457 → 57.021 | 61.699 → 48.981 | 7.760 → 8.260 | 46.536 → 46.785 |

All runs completed 1,200 px each way and delivered 240 inputs. Actual input
rates were 59.498–60.058 Hz, the trace interval was 16.666 ms, and every run
had zero drops, long tasks and incomplete reporters/events. Both arms started
389 additional reads and vector builds during the forward traversal, with no
pending atlas or restore work at the turn or end. The forward latency result
is consistent; CPU drawing cost is not reduced, return latency is mixed, and
first traversal still does not consistently reach 60 displayed updates/s.
Presented wheel-event counts were 94/100/100 before and 95/82/88 after;
latencies describe that population, not all 120 input events. Median wheel
latency was also mixed (44.719 → 43.887, 37.229 → 42.140,
43.531 → 35.147 ms), so the consistent result is specifically the p95 tail.

A post-hoc CPU-side check mapped each forward presented renderer frame to the
last completed scroll observation at or before its start, excluding held
pictures. Distinct positions rose from 102/106/104 to 118/108/113, out of 120
requested steps. This suggests the extra frames were not solely resource
updates, but it is not a join to compositor presentation and cannot establish
how many positions actually reached the screen.

Three further AB/BA/AB pairs used the real **120 Hz headed panel**, with the
same approximately 60 Hz input. They are not physical-60-Hz measurements.

| Pair | Forward presented-wheel p95 (ms), before → after | Return presented-wheel p95 (ms) | Whole-capture dropped intervals |
| --- | ---: | ---: | ---: |
| 1 | 53.861 → 53.442 | 50.345 → 47.195 | 17 → 8 |
| 2 | 53.038 → 49.755 | 49.450 → 48.889 | 9 → 9 |
| 3 | 53.607 → 53.564 | 47.427 → 44.846 | 11 → 15 |

Headed travel and input counts all passed, with no long tasks or incomplete
reporters/events. Delivered input ranged from 59.748 to 60.068 Hz; the display
interval was 8.333 ms. Forward active display rates rose from 58.744–59.853 to
64.042–67.571 Hz, but these counts include resource updates between inputs:
they do not prove more distinct scroll positions. Forward presented wheel
event counts also fell from 112/111/117 to 97/104/103. Report the latency
population and drops alongside the rate; this is not a claim of uniformly
smoother headed output. Main-update latency medians remained about 27.5 ms.

The existing cold-open harness then ran three headed pairs in fresh sessions,
with warm network/OS caches and the same diagnostics in both arms. It measures
CPU-presented mask draws, not display feedback. Every run requested 228 masks,
painted all 156 visible masks, used no threaded window layout, and recorded no
long tasks.

| Pair | First/complete visible paint (ms), before → after | Last requested mask ready (ms) |
| --- | ---: | ---: |
| 1 | 559.455 → 558.685 | 251.990 → 261.650 |
| 2 | 563.750 → 559.850 | 256.010 → 347.735 |
| 3 | 566.845 → 566.645 | 251.255 → 252.245 |

Visible loading did not regress in these pairs. The second candidate's longer
readiness tail is retained; moving work into a task does not promise unchanged
resource-completion time. These absolute open times include the normal window
opening path and should not be substituted for earlier harnesses' timings.

All three headless desktop screenshot pairs were byte-identical. All six
headed/ startup pairs had byte-identical Glyphs window crops; headed pair 3
and startup pair 2 differed only in the desktop clock (132 and 101 pixels,
respectively, at up to 170/channel). Visual inspection checked the populated
grid, sidebar counts, search, scrollbar, status, window chrome and desktop.

A separate experimental missing-mask draw observer reported zero misses in
both settled arms and an open-and-scroll control. That control did not establish
positive detection, so the observer was removed and its zero is not evidence
that every intermediate frame was complete. Its scratch patch and captures
remain diagnostic artifacts only. Settled pixels and the existing population
capture are the correctness evidence for this stage.

Artifacts under `/tmp/pc-skia-perf/`: `post-frame-{before,after}{1,2,3}*`,
`post-frame-headed-{before,after}{1,2,3}*`,
`post-frame-startup-{before,after}{1,2,3}*`, `post-frame-final-pixels.txt`, and
`post-frame-mask-*`. The new scheduler test fails on the old implementation
because jobs run inside rAF. It passes with the task scheduler and checks both
task/fallback race orders; existing tests cover a stalled frame clock and hosts
without rAF. The queue, mask and damage tests passed 34 tests, 357 assertions.
Lint, formatting, typecheck and the full suite passed: 14,131 tests, 114 skips,
zero failures. All captured browser console logs were free of errors, all
twelve scored wheel trace/capture joins passed, and `git diff --check` passed.

## Reusing a mask owner's tint paint

A fresh first-traversal profile after the scheduler change attributed
149.287 ms to mask draws, including 25.327 ms under `ColorFilter.MakeBlend`,
across the forward phase. Each painted mask constructed and deleted a paint
and color filter even when its tint was unchanged. The candidate keeps one
paint per `SkiaMasks` owner, replaces its filter only when an RGBA value changes,
and deletes it on disposal. The remembered components are copied values, so
mutating an existing color object does not preserve an obsolete tint. There
is no growing color cache.

The resource regression test fails on baseline `a02982cfe`: 100 identical-tint
draws allocate and delete 100 paints and filters. The candidate creates one of
each, retains the paint until disposal, replaces filters for RGB and opacity
changes, and tolerates repeated disposal and post-disposal draws. The pixel
oracle records with one tint, changes the retained paint, then compares replay
against a fresh owner's draw. It requires exact pixels at scales 1, 1.5 and 2,
fractional translation, and rotations 0°/17°, on explicitly asserted atlas and
fallback routes. The native binding's `ys_paint_color_filter` retains the filter
reference; native performance was not measured in this stage.

Three headless pairs and three headed pairs used isolated fresh sessions,
AB/BA/AB order, baseline `a02982cfe`, and the same wheel driver and workload:
120 × 10 px inputs each way, nominal 60 Hz, two commands in flight, Chrome 156,
ANGLE Metal, DPR 2 and a 2,880×1,800 backing. No attribution hook or CPU profiler
ran during scoring. The headless trace interval was 16.666 ms; the headed panel
was 120 Hz (8.333 ms), not physical 60 Hz.

| Environment / pair | Forward CPU draw median (ms), before → after | Forward CPU draw p95 (ms) | Presented-wheel p95 (ms) | Whole-capture dropped intervals |
| --- | ---: | ---: | ---: | ---: |
| Headless 1 | 6.480 → 6.060 | 7.880 → 7.570 | 51.103 → 48.932 | 0 → 0 |
| Headless 2 | 6.530 → 5.935 | 7.850 → 7.635 | 58.250 → 49.924 | 0 → 0 |
| Headless 3 | 6.370 → 6.075 | 8.055 → 7.780 | 44.535 → 61.223 | 0 → 0 |
| Headed 1 | 6.315 → 6.035 | 7.810 → 7.620 | 49.190 → 48.241 | 3 → 5 |
| Headed 2 | 6.375 → 6.005 | 8.020 → 7.465 | 55.963 → 49.399 | 7 → 3 |
| Headed 3 | 6.345 → 5.990 | 8.020 → 7.780 | 49.620 → 51.847 | 10 → 0 |

Return draw medians also fell in every pair: headless 5.450/5.470/5.430 →
5.165/5.120/5.195 ms, headed 5.440/5.510/5.465 → 5.115/5.145/5.205 ms.
The consistent result is less CPU drawing work. Latency is not consistently
better: headless forward medians increased from 37.908/40.722/39.967 to
44.139/43.734/43.579 ms, and pair 3's p95 worsened substantially. Headed forward
medians improved from 40.605/45.857/40.890 to 39.341/40.464/37.337 ms, but drops
and tails remained mixed. Do not describe this as a general latency win.

Headless forward active display rates were 57.987/55.927/59.021 →
58.981/58.995/58.555 Hz. Headed rates were 62.114/63.581/66.134 →
63.602/63.110/61.471 Hz; these include resource updates between wheel events.
Forward presented wheel-event counts were headless 90/87/93 → 91/91/92 and
headed 99/97/104 → 100/95/94, out of 120 inputs. Neither rate is proof that every
input position was displayed. Consistently smooth first-use scrolling remains
unfinished.

All twelve runs completed 1,200 px in both directions and delivered 240 inputs,
with no long tasks, incomplete reporters/events, or browser console errors.
Actual delivery ranged from 59.501 to 60.094 Hz. Each forward traversal still
started 389 source reads and vector builds; atlas/restore queues were empty at
the turn and end. All six Glyphs window screenshot crops are byte-identical.
Complete desktops differ only in the clock: 225/116/104 pixels headless and
72/122/132 headed, at up to 172/channel. Visual inspection checked the complete
grid, sidebar counts, filter field, scrollbar, status and window/desktop chrome.

A separate candidate CPU profile attributed 117.357 ms to mask drawing versus
149.287 before; no `MakeBlend` samples appeared under mask draws in the extracted
profile. Layout flush remained substantial (259.387 → 269.005 ms), as did
`scrollTo` (484.966 → 489.061 ms). These are overlapping sampled totals from
separate attribution runs, not paired wall-clock timing or a sum of frame cost.
They identify layout/input work as the next remaining area, while the unprofiled
pairs establish the drawing-cost reduction.

Artifacts under `/tmp/pc-skia-perf/`: `post-frame-profile*`,
`mask-allocation-profile*`, `tint-reuse-{headless,headed}-{before,after}{1,2,3}*`,
`tint-reuse-profile*`, `tint-reuse-allocation-profile*`, `tint-reuse-pixels.txt`,
`tint-reuse-audit.txt` and `tint-reuse-baseline-test.log`.
Lint, formatting, typecheck and the full test suite passed (14,133 tests,
114 skips, zero failures), as did `git diff --check`. The full suite includes
the explicit atlas/fallback route assertions and the existing glyph-filter,
damage-repaint and disposal coverage.

## Rejected: retaining Yoga-local boxes across clean layouts

The post-tint profile still attributed 269.005 ms to `SceneLayout.flush` over
the forward wheel phase. Its direct children included `place` (74.710 ms),
`lay` (48.412 ms), restructuring (31.641 ms), Yoga calculation (16.277 ms) and
scrollbar decisions (13.275 ms); the flush itself had 47.759 ms of self time.
These are sampled attribution totals, not per-frame times.

An experiment retained each visited node's local border and content rectangles
while Yoga's root stayed clean. Dirty calculations, structural changes, root
attachment changes, exceptions and disposal cleared the map. Projection still
used the original local coordinates, including fractional scroll offsets; it
did not change style resolution or the inputs that select a sparse pass.
The additional state was one map entry and two rectangles per visited node.

The targeted geometry test eliminated 2,000 border and 2,000 content reads for
each scroll of a settled 1,000-tile fixture, with exact equality against a fresh
layout. It failed on baseline `f5df1b730` with the expected 2,000/2,000 reads.
The candidate passed 74 layout tests and 2,224 assertions, including the two
320-step mixed-mutation oracles and hidden-subtree cases. That established the
mechanism and correctness in the fixtures, but not a useful browser saving.

The same isolated AB/BA/AB protocol then ran three headless and three headed
Glyphs pairs against `f5df1b730`: 120 × 10 px wheel inputs each way, nominal
60 Hz delivery, two commands in flight, Chrome 156 / ANGLE Metal / DPR 2.
Headless intervals were 16.666 ms; the physical headed panel was 120 Hz
(8.333 ms). Scoring contained no CPU profile or attribution hook.

| Environment / pair | Forward renderer input median (ms), before → after | Forward CPU draw median (ms) | Presented-wheel p95 (ms) | Whole-capture dropped intervals |
| --- | ---: | ---: | ---: | ---: |
| Headless 1 | 5.989 → 6.077 | 6.055 → 6.240 | 41.613 → 53.297 | 0 → 0 |
| Headless 2 | 5.941 → 6.088 | 6.055 → 6.065 | 47.984 → 61.783 | 0 → 0 |
| Headless 3 | 5.709 → 5.936 | 5.980 → 6.165 | 53.272 → 55.042 | 0 → 0 |
| Headed 1 | 5.711 → 5.656 | 5.845 → 5.880 | 46.877 → 47.584 | 1 → 1 |
| Headed 2 | 5.603 → 5.686 | 5.895 → 5.850 | 52.288 → 52.339 | 2 → 3 |
| Headed 3 | 5.674 → 5.725 | 5.940 → 5.940 | 46.059 → 52.245 | 1 → 10 |

Input time is the `RendererMainProcessing` stage for presented wheel events.
Neither it nor drawing improved consistently. Headless forward active display
rates were 59.064/57.505/56.454 → 56.544/57.991/56.468 Hz; headed rates were
63.612/62.267/61.544 → 64.042/67.088/64.315 Hz. The latter include resource
updates between inputs and do not offset the worse latency and drop results.
Actual input delivery across the Glyphs phases ranged from 59.024 to 60.264 Hz,
so the runs do not establish an exact latency penalty attributable to the cache.
They provide no useful improvement to justify retaining it.

A single headless Sheet control pair also showed no CPU benefit: forward input
median 3.397 → 3.445 ms, draw median 5.530 → 5.600 ms, active display rate
59.482 → 59.461 Hz, and wheel p95 36.429 → 44.705 ms. Both runs had zero dropped
intervals. This is one control pair, not a general Sheet performance result.

All fourteen scored runs completed the requested travel and 240 inputs, with
zero long tasks, incomplete reporters/events and browser console errors.
Every Glyphs forward traversal still started 389 source reads and vector
builds, and atlas/restore queues were empty at the turn and end. All six Glyphs
window crops were byte-identical. Full desktops differed only in the clock
(headless 116/104/72 pixels; headed 122/132/101, maximum 172/channel). Visual
inspection confirmed the full grid, sidebar, search field, scrollbar, status
and desktop chrome.

A separate candidate profile attributed 248.182 ms to layout flush and
472.684 ms to `scrollTo`, versus 269.005 and 489.061 ms before. `lay` accounted
for 43.325 ms versus 48.412 ms. Those separate sampled profiles do not override
the unprofiled pairs: the real interaction did not reproduce the unit fixture's
large saving. **The production change and its cache-specific test were reverted.**
No new retained geometry cache ships, and the previous validated code remains.

Artifacts under `/tmp/pc-skia-perf/`: `computed-boxes-candidate.patch`,
`computed-boxes-tests.log`, `computed-boxes-baseline-test.log`,
`computed-boxes-{headless,headed}-{before,after}{1,2,3}*`,
`computed-boxes-sheet-{before,after}*`, `computed-boxes-profile*`,
`computed-boxes-layout-profile-breakdown*`,
`computed-boxes-tint-reuse-profile-totals*`, `computed-boxes-audit.txt` and
`computed-boxes-pixels.txt`. Only this evidence and the session narrative are
retained; the full production gates from the preceding commit remain applicable.

## Wheel layout attribution and rejected read-time projection

The new `capture-window-wheel.py --layout-probe` distinguishes tree flush calls
from actual synchronous layout. A baseline capture had 1,881 forward tree
flush calls but only 120 `SceneLayout.flush` calls, exactly one per delivered
wheel step. All 120 ran inside scroll commands. There was no second layout
after each handler to remove by deferring it. Offset reconciliation also nests
scroll commands; their inclusive durations must not be added together.

Those 120 layouts visited 116,904 nodes while restyling only 1,308. There were
87 one-pass and 33 two-pass layouts; ordinary steps between row changes visited
757–1,009 unchanged nodes. The diagnostic attributed 265.820 ms to forward
layout and 233.440 ms on return. These instrumented times are attribution,
not performance scores.

A prototype reused the layout worker's existing identity: lay out at zero
scroll offsets, then shift stored rectangles when they are read. A synchronous
adapter reused `scrollShift`/`shiftLaidOut`, memoized the projected nodes until
the next flush, and kept scroll offsets out of the style-input key. It preserved
immediate layout reads, geometry revisions, viewport projection and disposal.
The same diagnostic then visited 19,848 nodes forward and 19,488 on return,
with layout totals 152.420 and 140.540 ms. The number of layouts and their pass
distribution stayed unchanged.

Correctness checks passed: exact fractional-offset comparison with fresh layout,
640 additional mixed-mutation steps, and existing nested-scroll, transformed
overflow, focus-reveal and hit-geometry tests. The full gates passed with the
prototype (14,135 tests passed, 114 skipped, zero failures). A separate CPU
profile attributed 162.587 ms to layout versus 269.005 ms in the earlier baseline
profile, but the adapter's `get` path accounted for 59.430 ms, including ancestor-shift
and node-projection work. Sampled `scrollTo` fell 489.061 → 425.297 ms while
`drawFrame` rose 764.065 → 774.125 ms. These overlapping sampled totals are not
paired timing evidence and cannot establish an overall speedup.

Three isolated headless pairs against `f5df1b730`, in AB/BA/AB order, used the
same 120 × 10 px wheel workload each way, nominal 60 Hz input, two commands in
flight, Chrome 156 / ANGLE Metal / DPR 2. Every trace measured a 16.666 ms
interval. The scored runs had no layout probe or CPU profile.

| Pair | Forward renderer input median (ms), before → after | Forward CPU draw median (ms) | Forward wheel p95 (ms) | Forward active display rate (Hz) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 5.942 → 6.427 | 5.975 → 6.365 | 56.641 → 61.652 | 58.539 → 58.021 |
| 2 | 5.975 → 6.660 | 6.120 → 6.645 | 49.448 → 60.529 | 58.021 → 54.474 |
| 3 | 6.202 → 6.325 | 6.295 → 6.420 | 51.726 → 46.224 | 59.035 → 59.023 |

Return draw medians also rose in all three pairs: 5.085/5.250/5.525 →
5.625/5.925/5.580 ms. Return input medians and latency were mixed; wheel p95
was 46.299/46.202/47.239 → 47.302/48.973/40.852 ms. Forward presented wheel
counts were 88/90/93 → 76/74/97; active display counts include resource updates
and should not be interpreted as distinct presented scroll positions. Actual
input delivery across both directions ranged from 59.471 to 60.062 Hz.

All six captures completed 1,200 px both ways and 240 inputs, with zero long
tasks, dropped intervals, incomplete reporters/events or console errors.
Each forward traversal still started 389 source reads and vector builds;
atlas/restore queues were empty at the turn and end. All three Glyphs window
crops were byte-identical. Two full-desktop pairs were also byte-identical;
pair 1 differed only in 136 clock pixels, up to 172/channel. The complete grid,
sidebar, search field, scrollbar, status and desktop chrome were inspected.

**The projection adapter, renderer integration and adapter-specific tests were
reverted.** Fewer layout visits did not produce lower input or drawing medians
in the real workload, and retaining another projected copy of the scene was
not justified. No headed or native performance claim is made for this rejected
prototype. The diagnostic remains available; the next experiment must measure
the complete input-and-draw budget, not treat traversal count as the objective.

Artifacts under `/tmp/pc-skia-perf/`: `scroll-layout-probe*`,
`scroll-projection-candidate.patch`, `scroll-projection-diagnostic*`,
`scroll-projection-headless-{before,after}{1,2,3}*`,
`scroll-projection-profile*`, `scroll-projection-audit.txt`, and
`scroll-projection-{lint,format-check,typecheck,test,tests}.log`.
Production is restored exactly to the preceding validated implementation;
only the opt-in driver diagnostic, its documentation and these results remain.

## Per-root paint attribution and rejected lazy traversal paints

The opt-in `capture-window-wheel.py --paint-probe` times each root's
`paintCached` call, including cache maintenance and replay. A separate
headless diagnostic attributed 483.905 ms over 121 forward paints to the
Glyphs window (median 3.975 ms), versus 64.170 ms to the largest surface root
(median 0.475 ms). The other roots had medians of 0.135, 0.125 and 0.010 ms.
On return, the window's median was 3.435 ms. These instrumented times identify
the larger cost; they are not scores. The probe records root kind and node
count, restores its wrapper, and rejects overflow beyond 20,000 entries.

The painter allocated and deleted a native `Paint` for every visited node,
including containers and masks that never used it. The candidate creates that
visit's paint on its first use instead. Ownership remains per visit; there is
no cross-widget reuse or retained cache. Optional cleanup preserves disposal
when a native acquisition throws, including gradients created before the paint.

Three headless pairs against `f5df1b730`, in AB/BA/AB order, used the unchanged
120 × 10 px wheel workload in each direction, nominal 60 Hz input and two
commands in flight. Chrome 156 / ANGLE Metal / DPR 2 measured a 16.666 ms
interval. No paint probe, layout probe or CPU profile was enabled while scoring.

| Pair | Forward CPU draw median (ms), before → after | Return CPU draw median (ms) | Forward wheel p95 (ms) | Return wheel p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 6.300 → 5.755 | 5.645 → 5.000 | 60.700 → 44.487 | 46.755 → 43.595 |
| 2 | 6.010 → 6.055 | 5.175 → 4.955 | 49.929 → 57.274 | 45.385 → 36.591 |
| 3 | 6.085 → 5.925 | 5.310 → 5.280 | 52.407 → 48.151 | 45.605 → 39.429 |

Forward active display rates were 54.025/58.438/54.450 →
59.513/57.497/59.509 Hz, with presented wheel counts 83/93/85 → 92/86/96.
Drawing fell in five of six directions; forward latency remained mixed.
These active display counts include resource updates, not just distinct scroll
positions. No physical 60 Hz or native-host performance claim follows from
these headless runs.

The first headless window comparison differed at 81 pixels by at most 2/channel.
Baseline 1 versus baseline 2 and baseline 3 reproduced exactly those same
81 pixels; all three candidate windows were byte-identical to each other and
to baselines 2 and 3. This is the existing atlas-order nondeterminism, not a new
pixel tolerance. Full-desktop differences also included the live clock. Visual
inspection confirmed the grid, sidebar, search field, scrollbar, status and
window/desktop chrome.

Three further AB/BA/AB pairs on the headed **120 Hz** panel measured an 8.333 ms
interval, with the same nominal 60 Hz input:

| Pair | Forward CPU draw median (ms), before → after | Return CPU draw median (ms) | Forward wheel p95 (ms) | Return wheel p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 5.790 → 5.890 | 4.975 → 4.890 | 46.259 → 48.124 | 44.762 → 39.623 |
| 2 | 5.915 → 5.560 | 5.055 → 4.870 | 47.868 → 50.246 | 49.298 → 44.876 |
| 3 | 5.855 → 5.685 | 5.125 → 4.945 | 52.060 → 48.665 | 48.223 → 46.054 |

Headed forward dropped intervals were 2/3/7 → 0/0/1; return drops were
0/0/1 → 0/0/0. Active display rates, which can exceed the input cadence due to
resource-driven updates, were 65.615/63.983/70.318 → 62.543/64.287/63.019 Hz.
Forward presented wheel counts were 96/91/94 → 98/100/95. All three headed
window crops were byte-identical; the desktop differed only in 104/72/122 live
clock pixels (maximum 170/169/170 per channel).

All twelve Glyphs captures completed 1,200 px in each direction and delivered
240 wheel inputs. Actual input delivery ranged from 59.509 to 60.063 Hz.
There were no long tasks, console errors or incomplete reporters/events. Every forward run
started 389 source reads and vector builds, and atlas/restore queues were empty
at the turn and finish. The smaller draw cost did not come from skipping
travel or resource work.

Because the change affects every widget, three headed Sheet pairs used the
same wheel delivery against a 1,000-cell document. The first pair's return draw
slowdown prompted the additional BA/AB pairs:

| Pair | Forward CPU draw median (ms), before → after | Return CPU draw median (ms) | Forward wheel p95 (ms) | Return wheel p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 5.685 → 5.435 | 5.425 → 5.715 | 38.271 → 39.389 | 39.651 → 43.924 |
| 2 | 5.790 → 5.715 | 5.215 → 5.150 | 44.867 → 44.423 | 38.793 → 43.889 |
| 3 | 5.690 → 5.705 | 5.135 → 5.260 | 38.794 → 44.897 | 40.839 → 38.596 |

Sheet showed no repeatable drawing benefit, and wheel p95 rose in four of six
directions. Its forward dropped intervals were 0/1/2 → 0/1/0; return drops
were 0/0/0 → 2/0/1. All six completed the full travel with 240 inputs, no long
tasks, incomplete events/reporters or console errors. All Sheet window crops
were byte-identical. Full desktops differed in the live clock in pair 1
(101 pixels, maximum 170/channel), a taskbar status icon in pair 2 (364 pixels,
maximum 93, bounds 2351,1759–2379,1787), and nowhere in pair 3.

**The lazy-allocation prototype and its changed tests were reverted.** Its
modest Glyphs drawing saving was insufficient to justify another accessor in
every widget's hot paint path without a repeatable benefit in the text-heavy
control. This does not prove that native allocations are free; it rejects this
particular way of removing them. The per-root probe and the evidence remain.

The prototype passed lint, format, type checking and the full test suite:
14,134 passed, 114 skipped, zero failures. The first suite attempt stopped on
a Wren worker output assertion that observed `three` before its newline;
that file passed in isolation, and the complete rerun passed. The focused
painter/recipe/viewport tests also passed (28 tests, 1,847 assertions), including
native error cleanup and repeated empty/filled paints. After the experiment,
both production and test files were restored byte-for-byte to `7872badff`.

Artifacts under `/tmp/pc-skia-perf/`: `root-paint-probe*`,
`painter-profile-breakdown*`, `lazy-node-paint-candidate.patch`,
`lazy-node-paint-{headless,headed}-{before,after}{1,2,3}*`,
`lazy-node-paint-sheet-{before,after}{1,2,3}*`, `lazy-node-paint-audit.txt`,
`lazy-node-paint-sheet-audit.txt`, and `lazy-node-paint-*-final.log`.

## Scroll raster copying: useful mechanism, insufficient eligibility

An opt-in experiment now lives entirely under `scripts/renderer/`. It owns an
aligned offscreen window raster, copies the overlapping viewport pixels after
an integer-pixel scroll, then clears and repaints the exposed strip and the
scrollbar. The `full` arm uses the same raster but always repaints; the ordinary
renderer is a third control. Global scene/resource revisions and non-scroll
invalidations conservatively reject copying. This is not production eligibility
for arbitrary backgrounds, overlap, clips, transforms or live content, and the
probe's raster is not integrated with the production memory budget.

Two initial screens used Chrome 156, ANGLE Metal, DPR 2, 1440×900 CSS pixels,
**headless 60 Hz**, 120 wheel steps of 10 px each way, nominal 16.667 ms cadence
and at most two outstanding commands. These are **single runs per arm, not
three-pair acceptance results**. No pixel readbacks or attribution probes ran
inside these timing intervals. “Warm range” traversed down and back before the
capture; “first range” only settled the initial viewport.

| Range / arm | Forward CPU draw mean / median (ms) | Return mean / median (ms) | Forward wheel p95 (ms) | Return wheel p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| First / ordinary | 6.192 / 6.125 | 5.223 / 5.120 | 53.807 | 44.615 |
| First / full | 6.588 / 6.295 | 5.502 / 5.290 | 42.162 | 38.197 |
| First / copy | 6.565 / 6.510 | 4.874 / 5.445 | 45.263 | 44.869 |
| Warm / ordinary | 5.074 / 4.965 | 5.042 / 4.930 | 46.347 | 45.162 |
| Warm / full | 5.505 / 5.205 | 5.420 / 5.065 | 47.023 | 40.809 |
| Warm / copy | 4.556 / 4.920 | 4.506 / 4.795 | 51.780 | 45.758 |

Only 55 of 245 first-range paints and 86 of 242 warm-range paints copied.
In the first return phase, the enclosing renderer frame's median was 2.760 ms
for 39 copied paints versus 5.630 ms for 85 full paints. That is a conditional
cost comparison, not proof of halving the whole workload: the full frames also
contain the changes that disqualify copying. Warm forward active display rate
was 60.017 Hz ordinary, 59.511 Hz full, and 56.527 Hz copy. The lower mean draw
cost did not establish a presentation improvement.

The warm captures performed **zero new source reads or vector builds**, but
still evicted 24 atlas pages in the ordinary arm and 25 in each experimental
arm. The latter had 551 atlas fills during the scored traversal. This is a
warm source cache, not a stable atlas. Atlas pages have an 8 MiB LRU budget;
page release and rebuilding advance its revisions. Independently,
`SkiaMasks.set/delete` advance the owner's revision as virtualized rows are
recreated. Both experimental warm arms observed 120 scene changes, 125 mask
revision changes and 50 atlas revision changes between paints. Broad revision
guards therefore discard reusable pixels even when a change might lie outside
the copied region. Making that narrower requires proving visible damage and
resource dependencies; simply ignoring the revisions is not safe.

All six screens delivered 240 inputs and travelled 1,200 px each way, with no
long tasks, console errors, incomplete reporters/events or dropped intervals.
First-range forward reads/builds were 389 in every arm; return reads/builds were
zero. Atlas and restore queues were empty at each sampled turn and finish.
The warm window screenshots were byte-identical across all three arms. In the
first-range screen, both experimental windows differed from ordinary at the
same 81 pixels, maximum 2/channel, matching the previously measured atlas-order
class. Visual inspection checked the icon grid, sidebar and counts, search,
scrollbar, status, window chrome and desktop.

A subsequent normal-renderer parity test caught a probe error: window opacity
was applied while painting the backing rather than when compositing it. The
probe now follows production's opaque backing plus composite opacity. The
screens above predate that correction and remain exploratory, not acceptance
of the final probe. Unit coverage at DPR 1, 1.5 and 2 checks full-control parity,
copying in both directions at integer edges, changed-content fallback,
fractional-edge fallback, and restoration of all hooks. At DPR 1.5 this
fixture's client edges are fractional, so it correctly takes no copy path.

The final real-WebGL verification, after the opacity correction, completed the
whole warm-range gesture and compared **42 copied frames against fresh full
renders: zero differing pixels**. Another 135 frames used the full path.
Verification is not scored: GPU readbacks and reference paints perturb pacing.
Earlier checks also found zero differing pixels across 35 short warm-travel
copies and 37 first-range copies. The final capture rejects missing readbacks,
an empty verification run, pixel differences and observation overflow, and
saves its screenshot before removing the experimental renderer.

**No production renderer change is accepted from this experiment.** The
mechanism is promising for stable content, but neither this eligibility policy
nor the first timing screens justify enabling it generally. The reusable probe
makes a subsequent bounded-damage integration measurable against both an
identical full-raster control and the existing renderer. Atlas eviction churn
is also now an explicit observation to investigate, not a claim that increasing
the budget would improve latency.

Validation: lint, formatting, type checking and the full suite passed
(14,133 tests, 114 skipped, zero failures). The probe's separate CanvasKit
tests passed at all three DPRs (3 tests, 43 assertions); the Python driver
parsed successfully. No SDK or application production file changed.

Artifacts under `/tmp/pc-skia-perf/`: `scroll-raster-screen-{standard,full,copy}*`,
`scroll-raster-warm-screen-{standard,full,copy}*`, `scroll-copy-verify*`,
`scroll-copy-cold-verify*`, `scroll-raster-final-verify*`, and
`scroll-raster-probe-tests.log`.

## Atlas-budget control: eviction explained, latency benefit unproven

The follow-up changes only the atlas limit inside a fresh browser session:
explicit 8 MiB control versus 32 MiB, applied after desktop boot and before
opening Glyphs. No production setting or budget changes. The driver now records
accounted atlas bytes, pages and sprites by size at start, turn and finish.
Both arms traverse the entire 1,200 px range down and back before scoring the
same warm traversal. Environment and input remain headless Chrome 156 / Metal /
DPR 2, measured 60 Hz, 120 × 10 px ticks each way, two commands in flight.

The 8 MiB arm retained 16 pages accounting for **7.625 MiB**. Thirteen pages
held 302 sprites of the grid's 44×44@2 variant. During the scored round trip it
evicted 24 pages, refilled 526 sprites and took 26 snapshots, despite zero new
source reads or vector builds. The 32 MiB arm retained 26 pages accounting for
**12.625 MiB**, including 23 grid pages with 552 sprites. Its warm round trip
performed **zero evictions, atlas fills or snapshots**, also with zero new
source reads/builds. This isolates the warm atlas churn to capacity in this
range. The extra accounted storage is 5 MiB, not the 24 MiB difference between
the limits. Accounting conservatively includes surface and snapshot; it does
not measure physical residency or process RSS.

These are single screens, not repeated acceptance pairs:

| Arm | Forward CPU draw mean / median (ms) | Return mean / median (ms) | Forward wheel median / p95 (ms) | Return median / p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Ordinary, 8 MiB | 5.085 / 4.965 | 4.960 / 4.960 | 41.647 / 45.482 | 38.345 / 44.760 |
| Ordinary, 32 MiB | 4.859 / 4.760 | 4.800 / 4.710 | 40.568 / 44.102 | 41.240 / 44.935 |
| Full-raster probe, 32 MiB | 4.866 / 4.795 | 4.835 / 4.715 | 41.914 / 46.575 | 41.848 / 45.974 |
| Copy probe, 32 MiB | 4.003 / 4.610 | 3.885 / 4.530 | 34.307 / 38.076 | 38.471 / 46.841 |

The stable-atlas copy arm copied 113 of 237 paints. It still observed 119 scene
and mask revision changes and 60 non-scroll invalidation batches; 119 paints
fell back because inputs changed. The full arm observed 120 scene/mask changes
and the same 60 invalidation batches. Atlas stability improves eligibility but
does not remove the broader row/resource invalidation problem. The copy arm's
active display rates were 59.553 Hz forward and 57.027 Hz back, versus
59.505/59.944 Hz for full and 60.035/60.026 Hz for ordinary at 32 MiB. Its smaller
CPU mean and better forward latency did not produce a consistent whole-gesture
presentation win.

All four captures completed the full travel and 240 wheel inputs, with no long
tasks, console errors, incomplete reporters/events or dropped intervals. Atlas
and restore queues were empty at all three sampling points. The three 32 MiB
window crops were byte-identical to each other. Relative to the 8 MiB window,
they differed at the same 100 pixels by at most 2/channel within the icon grid;
this is recorded rather than presented as byte parity between budgets. Visual
inspection confirmed the grid, sidebar, search, scrollbar, status and desktop
chrome. The timing captures did not run per-frame pixel verification.

A separate 32 MiB warm-range GPU oracle completed the same travel and verified
all 49 copied frames against fresh full renders with zero differing pixels;
116 frames took the full route. Its readback-perturbed timings are not scores.

**Keep the production budget at 8 MiB.** The control establishes why the atlas
keeps rebuilding, but the measured draw saving alone does not justify increasing
the default, and one screen cannot establish a latency benefit. A stable atlas
is now an explicit experimental control for the next copied-region damage
investigation, rather than an assumption based on zero source reads.

The Python driver passed syntax and invalid-budget checks (7 and 65 MiB reject
before browser startup), and lint/format checks passed. This stage changes only
the Python driver and documentation; the production code and TypeScript probe
remain as validated by the preceding full suite and pixel tests.

Artifacts: `/tmp/pc-skia-perf/atlas-budget-screen-{8,32}*`,
`atlas-budget-{full,copy}-32*`, and `atlas-budget-verify-32*`.

## Scroll copying across offscreen changes: correct pixels, mixed pacing

The next opt-in policy compares the scene in content coordinates. Changes to
rows entirely outside the copied overlap can pass; changed visible state,
geometry, retained-child order, mask identity or explicit node damage cannot.
Stationary chrome must also match. Global invalidation and atlas/resource
revisions retain their full-paint guards. The same comparison runs in the
`full` control. This remains a fixed-fixture experiment under `scripts/renderer`,
not a production policy for arbitrary overlap, clips, effects or live surfaces.

A warm, stable-atlas headless screen (32 MiB session limit, measured 60 Hz)
raised copying to 237 of 241 paints, with 4,320 offscreen changes ignored and
no region rejection. Forward/return CPU draw means were 3.914/3.692 ms versus
ordinary 4.734/4.657 and full-control 6.201/5.901. However, wheel medians were
40.457/40.494 ms versus ordinary 33.109/37.661. The full comparison itself costs
about 1.2–1.5 ms here. This single screen did not establish a latency win.

The first headed attempt exposed a separate first-use cost. Copying a snapshot
back into its own surface with a source-blend subrect draw produced a **305.160
ms first-copy frame**, including **299.785 ms in submit**. Renderer
`GetProgramiv` waits of 217.480 and 76.499 ms align with GPU program-link waits
of 216.987 and 75.952 ms. The 309 ms long task and 58 forward dropped intervals
remain in that result; they are not trimmed as warm-up. A clipped whole-image
source-blend variant shortened the stall but still linked two programs, so
that run could not prove the problem removed rather than driver-cache warmed.

The retained probe now alternates two surfaces. It clears the destination,
draws the previous window image with ordinary image blending, then clears and
copies the moving overlap before painting the strip and scrollbar. None of
the first copied frames in the three subsequent pairs had `GetShaderiv`,
`GetProgramiv` or `MainLinkLoadEvent::wait` spans. They took 6.730, 6.325 and
5.830 ms, including 0.685, 0.930 and 0.665 ms in submit. This demonstrates the
absence of those waits in these captures, not a guarantee against all future
shader compilation. Both surfaces account for 12,300,288 bytes (11.73 MiB),
excluding extra backend storage and outside the production raster budget.

Three fresh-session pairs used headed Chrome 156, ANGLE Metal, M1 Pro, DPR 2,
1440×900 CSS pixels and the physical **120 Hz** panel (8.333 ms trace interval).
The initial viewport was settled, but the travelled range was not prewarmed.
The atlas limit was the production 8 MiB. Each direction received 120 real wheel
inputs of 10 px, nominally every 16.667 ms, with at most two commands in flight.
Order was copy/ordinary, ordinary/copy, copy/ordinary. No tests, readbacks or
attribution probes ran alongside scoring. Each pair compares the complete
experimental route with the ordinary renderer, not just the copy operation.

| Pair / direction | CPU draw mean, ordinary → copy (ms) | CPU median (ms) | Presented wheel median / p95, ordinary → copy (ms) | Dropped intervals, ordinary → copy |
| --- | ---: | ---: | --- | ---: |
| 1 forward | 6.092 → 5.264 | 5.910 → 4.310 | 40.754 / 49.166 → 41.995 / 49.915 | 0 → 2 |
| 1 return | 5.185 → 4.432 | 5.130 → 3.725 | 37.729 / 45.899 → 41.916 / 43.942 | 2 → 3 |
| 2 forward | 6.104 → 5.402 | 6.000 → 4.705 | 38.967 / 47.364 → 43.867 / 52.325 | 0 → 10 |
| 2 return | 5.238 → 4.254 | 5.160 → 3.710 | 39.907 / 41.139 → 38.023 / 39.137 | 1 → 0 |
| 3 forward | 6.066 → 5.304 | 5.880 → 4.570 | 40.864 / 50.509 → 40.958 / 49.808 | 3 → 6 |
| 3 return | 5.111 → 4.315 | 5.115 → 3.680 | 41.033 / 50.049 → 37.505 / 45.430 | 0 → 1 |

Copied paints were 185/268, 180/275 and 184/284. Atlas/input changes forced
62/62/63 full paints; zero-distance or oversized displacement forced another
20/32/36. Ordinary forward active display rates were 62.0–64.6 Hz versus
69.4–77.7 for the experiment; return rates were about 59 Hz in both. More
resource-driven draws do not establish smoother delivery of the 60 Hz inputs.
The single full-control screen had CPU means 7.328/6.338 ms and wheel medians
43.921/39.234, reinforcing that comparison and raster management add work.
The experimental runs' largest frames (17.830, 19.455 and 19.070 ms) were full
paints at the 1,200 px endpoint, with 15.425–16.675 ms in compose. They were not
copied frames or a repeat of the initial shader stall. Endpoint resource work
and the probe's lack of zero-displacement reuse remain in these scores.

All six timing captures delivered 240 inputs and travelled 1,200 px in each
direction, with no long tasks or incomplete presentation reporters. The three
settled Glyphs-window screenshot comparisons were **byte-identical**. Visual
inspection checked the grid, sidebar and counts, search, scrollbar, status,
window chrome and surrounding desktop. A separate final real-WebGL oracle
compared **100 copied frames with full paints: zero differing pixels**, with
68 full fallbacks. Earlier same-surface region checks were also exact (125
warm/stable-atlas copies and 99 first-traversal/default-budget copies).

**The CPU saving is repeatable; a presentation improvement is not established.**
No production renderer or atlas-budget change is accepted. The next measurable
items are the coarse atlas revision guard and full paints when the scroll
position is unchanged. Narrowing either requires preserving dependencies of
pixels already in the raster, not merely ignoring a counter.

Validation: lint, formatting, type checking and the full suite passed
(14,133 tests, 114 skipped, zero failures). The separate scroll probe suite
passed six DPR/policy cases with 104 assertions, including offscreen mutation,
insertion and invalidation, visible changes, geometry and order changes,
fractional fallback and hook cleanup. Python syntax and the policy argument
guard passed. All seven timing runs and the final GPU oracle had no console
errors. No SDK or application production file changed.

Artifacts under `/tmp/pc-skia-perf/`: `scroll-region-screen-*`,
`scroll-region-headed-*`, `scroll-region-clipped-*`,
`scroll-region-alternate-{standard,copy}{1,2,3}*`,
`scroll-region-alternate-full1*`, `scroll-region-alternate-verify*`, and
`scroll-region-alternate-report.txt`.

## Sampled atlas dependencies and unchanged-frame reuse

The `sampled` scroll-probe policy retains atlas dependencies with the pixels
that use them. A full paint replaces the set; a partial copy keeps its old
entries and adds those drawn in the strip and scrollbar. Changes to sampled
versions force a full paint, including changes detected during painting.
Unrelated global atlas revision increments no longer discard the whole image.
The set is deliberately conservative until the next full paint: entries whose
pixels have scrolled away may still cause a fallback. Zero-displacement frames
with unchanged content composite the existing snapshot without another paint,
snapshot or surface swap. Global invalidation and the other guards remain.
This is still experimental code, not a production renderer change.

A separate real-WebGL oracle at the default 8 MiB atlas limit completed the
1,200 px round trip with **131 copies and 22 unchanged-frame reuses, all
byte-exact against full renders**. Only seven paints were full: initialization
and six sampled-atlas changes. The preceding global-atlas policy's oracle had
68 full paints. Reference paints/readbacks alter scheduling, so these counts
show coverage and the guard's effect, not scored latency.

Three fresh headed Chrome 156 / ANGLE Metal / M1 Pro / DPR-2 pairs used the
same initial-viewport-only warm-up, 120 × 10 px wheel ticks each way, nominal
16.667 ms input cadence and two outstanding commands. The physical panel's
trace interval was 8.333 ms (120 Hz). Order was ordinary/candidate,
candidate/ordinary, ordinary/candidate, with one old-policy control after the
first pair. No tests, reference paints or profilers ran alongside scoring.

| Pair / direction | CPU draw mean, ordinary → sampled (ms) | CPU p95 (ms) | Presented wheel median / p95, ordinary → sampled (ms) | Dropped intervals, ordinary → sampled |
| --- | ---: | ---: | --- | ---: |
| 1 forward | 6.163 → 4.108 | 7.840 → 5.295 | 40.814 / 50.134 → 39.108 / 46.612 | 4 → 1 |
| 1 return | 5.094 → 3.986 | 5.915 → 5.250 | 39.693 / 40.863 → 38.579 / 39.575 | 0 → 2 |
| 2 forward | 6.080 → 4.070 | 7.785 → 5.295 | 37.801 / 46.574 → 42.051 / 49.832 | 3 → 0 |
| 2 return | 5.246 → 3.899 | 6.045 → 4.680 | 40.959 / 50.191 → 40.640 / 41.724 | 1 → 0 |
| 3 forward | 6.107 → 4.103 | 7.820 → 5.255 | 40.973 / 50.019 → 38.192 / 46.456 | 8 → 1 |
| 3 return | 5.160 → 3.858 | 5.835 → 4.115 | 42.877 / 50.635 → 38.640 / 39.922 | 1 → 0 |

The CPU reduction is consistent: about 2 ms forward and 1.1–1.35 ms on return.
Wheel medians and p95 improve in five of six phases, but pair 2 forward is worse;
this is not uniformly lower latency. Whole forward/return dropped intervals
fall from 4/4/9 to 3/0/1 per pair, with pair 1 return individually worse.
Candidate forward active display rates are 72.6–73.7 Hz versus ordinary
63.6–67.1; return is about 59.5 Hz in both. Extra resource-driven updates make
that forward rate different from the 60 Hz input cadence and from panel refresh.

Candidate counts are 235/236/236 copies, 33/33/34 reuses and 7/6/6 full paints.
The interleaved old-policy control copied 182 times and fully painted 103,
with CPU means 5.482/4.377 ms, wheel medians 39.231/38.125 ms and 3/1 dropped
intervals. Its largest forward/return frames were 20.170/17.590 ms. Candidate
maxima are 11.950–12.695 ms forward and 11.190–13.885 ms return. The largest
candidate frames now reuse the image but still have 8.5–11.7 ms in desktop
compose; this phase includes more than the window image operation and needs
separate attribution before calling the remaining cost solved.

All six paired runs complete 240 inputs and the requested travel, with no long
tasks or incomplete presentation reporters. Each final window comparison
against its ordinary arm differs at the same **63 pixels, at most 2/channel**,
inside icon artwork (desktop bounds x=1034–1337, y=386–996). This magnitude is
consistent with the previously observed atlas-order variation, but these pairs
alone do not prove its cause. No tolerance is applied to the copy/reuse oracle.

A further headed timed run adds a check after both the capture marks and trace
end: request a frame without invalidating the raster, require a reuse, and
compare it with a fresh full paint on that same GPU and cache state. It passes
with **zero differing pixels**; its screenshot has the same 63-pixel difference
against the separate ordinary run. Thus the timed run's retained image is not
stale relative to its own full render. This post-capture check is now automatic
for sampled-policy copy runs. The full UI was visually inspected: complete grid,
sidebar counts, search, scrollbar, status and chrome remain aligned.

The mechanism now has a meaningful CPU saving and substantially fewer full
paints. Production integration still needs generic eligibility, budgeted raster
ownership and broader workload coverage. Shared paint-extent correctness also
needs review before it can become an eligibility boundary outside this fixture.
The production atlas budget and renderer remain unchanged.

Validation: lint, formatting and type checking passed; the full suite passed
14,133 tests with 114 skips and no failures. The final separate probe suite
passed nine DPR/policy cases and 203 assertions, covering sampled versus
unrelated version changes, dependencies retained across partial copies,
generation changes during paint, unchanged-frame reuse, visible mutations and
post-capture verification that does not invalidate the image. Python syntax
and argument validation passed. All timing and oracle console logs were free
of errors. No SDK or application production file changed.

Artifacts: `/tmp/pc-skia-perf/scroll-sampled-{standard,sampled}{1,2,3}*`,
`scroll-sampled-offscreen1*`, `scroll-sampled-verify*`,
`scroll-sampled-final-check*`, and `scroll-sampled-report.txt`.

### Review follow-up: glyph paint extents at viewport edges

The shared extent map expanded the widget box by two pixels, even when a
composed glyph used larger layers or an offset badge. A 16 px widget below a
100 px viewport could contain 40 px artwork extending into the viewport; both
visibility rejection and bounded damage then skipped visible ink. This is a
correctness fix to the existing culling optimization, not a new timing claim.

Extents now union the painter's actual base/inside/overlay rectangles, shadow
and halo reach, badge chrome, and the rotating sync symbol's maximum reach.
The same computation serves own-node damage and recursive subtree bounds, so
unclipped parents preserve overflowing artwork while existing ancestor clips
still bound descendants. Ordinary glyphs remain bounded.

The new regression tests failed before the fix (four failures across the
geometry and pixel tests). Afterward, 12 targeted extent/index/viewport tests
passed, as did typecheck. A separate browser WebGL comparison used the prior
committed extent function and the corrected function against an unculled full
render: bottom, left and top edge cases at scales 1, 1.5 and 2. Before lost
774–4,263 color channels per case (maximum delta 215); after and damage paints
had zero differing channels in all nine cases. Solid test artwork deliberately
reaches every layer edge; the screenshot was inspected for all nine reference,
before and after cells. This does not establish a new frame-time result.

Local artifacts: `/tmp/pc-skia-perf/glyph-extent-{before,after,targeted,types}.log`,
`glyph-extent-browser.json`, and `glyph-extent-webgl.png` in the same directory.

### Review follow-up: subpixel tile tracks

`TileGrid.tileSize(32, 0.5)` accepts a positive half-pixel height, but shared
`uniformWindow` clamped the row pitch to one pixel. With zero gap/inset/overscan,
a 100 px viewport realized 100 rows instead of 200; scrolling selected the
wrong model range. The helper now retains every finite positive pitch, using
its one-pixel fallback only for invalid/nonpositive input. Existing whole-pixel
collection geometry is unchanged.

Both new tests failed on the original code. After the fix, 27 row-window,
TileGrid and IconGrid tests passed. A real WebGL TileGrid with 1,000 rows at
DPR 2, after resize observations settled, realized 200/201/200 rows at scroll
positions 0/50.25/400, versus 100/101/100 before. The first realized row tops
were 0/50/400 after, versus 0/25/200 before. Screenshots show the previous blank
viewport area filled with rows after the fix. The initial browser attempt did
not await resize observations and retained the fallback ten-column layout;
that attempt was discarded and both arms repeated with the same settled
protocol. Local artifacts: `/tmp/pc-skia-perf/subpixel-row-{before,after}.log`
and `subpixel-grid-{before,after}.{json,png}`. This is correctness coverage,
not a performance score.

### Review follow-up: capture boundaries and the delayed-layout control

Complete CPU-thread spans (`X`) are now selected by overlap with the capture
and clipped at both boundaries. Previously the summary excluded every span
starting before the start mark, even if it occupied part or all of the marked
interval. Nested spans remain inclusive and must not be added as utilization.
PipelineReporter instance selection still uses its start timestamp. A synthetic
CLI trace verifies crossing-start, crossing-end, enclosing and nested spans;
only its one in-interval reporter is counted. Twelve trace tests pass. Reprocessing
`scroll-sampled-sampled1-trace.json` changes only `inclusiveThreadSpans`;
presentation, scheduler, input and per-phase results are identical. The existing
v5 output fields remain compatible; old inclusive-span totals can undercount
work at the start boundary.

The documented `--bulk-hold` reproduction failed after Glyphs virtualization:
`Repro did not exercise seed and delayed worker`. It now explicitly selects
automatic layout threads and realizes all tiles, restoring the TileGrid hook
alongside the existing fetch/worker/paint hooks. The output is labelled
`controlled-bulk-hold-v2-realize-all`, reports the realization policy and node
counts, and rejects a non-threaded or below-threshold run. Use the same driver
and helper in both arms; v1 timings are not comparable to this larger fixture.

The verified headed run recorded a 34-node cached seed, a delayed post at
7,973 nodes (threshold 1,500), nine cached samples while layout was pending,
and eventual current layout. It also recorded one synchronous settle and one
rejected reply; its first round trip was 1,153 ms with the injected 300 ms delay.
This repairs the reproducer, not the remaining stress-case fallback, and is
not a normal Glyphs startup score. The screenshot still contains loading tile
placeholders: current layout is the gate here, not completed icon resources. Local artifacts are
`/tmp/pc-skia-perf/hold-review-{before,after}.log`, `hold-review-after.json`,
`trace-span-fixture-summary.json`, and `trace-span-real-summary.json`.

All four review follow-ups passed the complete repository gates together:
lint, format check, typecheck, and full tests (14,139 passed, 114 skipped,
zero failures). The separate trace/interaction/scroll-copy tests passed
24 tests with 288 assertions, retaining the existing exact scroll-copy oracle.
Logs: `/tmp/pc-skia-perf/review-fixes-{lint,format,types,full-tests,renderer-tests}.log`.
These fixes do not promote the experimental scroll-copy path into production.

### Atlas LRU accounting during native display-list replay

Attribution of the experimental scroll-copy tail found desktop and taskbar
re-records inside slow reused-window frames. Their sampled atlas versions had
changed even though scene, layout and image inputs had not. Native SkPicture
replay bypassed the JavaScript sprite draw that touches an atlas page in the
LRU. New Glyphs pages could therefore evict pages used on every desktop frame.

Display-list recording now collects the pages actually sampled; replay touches
them in the existing LRU. Release/replacement clears the references. No page is
pinned, no budget is raised, and generation invalidation remains intact. The
new real-picture regression failed before the fix: a replayed page was evicted
before an unused page. It now verifies the opposite eviction order, byte-exact
replay, unchanged budget accounting, and eviction after the list is released.
Additional coverage excludes fallback images from page dependencies and checks
collector restoration after a nested recording throws.

The diagnostic candidate retained a byte-exact experimental window raster
against a fresh GPU render. Desktop/taskbar sampled-variant changes disappeared;
some re-records and slow frames remained. This attribution run is not scored.
Optional `--scroll-raster-timings` now separates setup, extent/state capture,
eligibility, raster and finish wall time; the enhanced `--paint-probe` identifies
other roots and atlas-notification invalidations. Both stay off during scoring.

Three fresh-session pairs then used **ordinary production scrolling**, against
isolated baseline `9ef5c9d13`, in AB/BA/AB order. Environment: headed Chrome 156,
ANGLE Metal on M1 Pro, DPR 2, 1440×900 CSS, physical 120 Hz (8.333 ms in every
trace). Each direction delivered 120 × 10 px wheel events at approximately
60/s with two commands in flight; all runs travelled 1,200 px out and back.
No paint probes, experimental raster, budget override, long tasks, incomplete
reporters or incomplete input events were present in these scoring intervals.

Every pair reduced atlas evictions **24 → 20**, snapshots **32 → 27**, and
desktop/taskbar records **4 each → 2 each**. Source/atlas work still exists; this
does not eliminate re-recording or make all pages fit in the unchanged 8 MiB
budget. Timings below are before → after, in milliseconds:

| Pair / direction | CPU mean | CPU p95 | Presented wheel median | Presented wheel p95 | Dropped intervals |
| --- | --- | --- | --- | --- | --- |
| 1 forward | 6.06 → 6.05 | 7.67 → 7.35 | 39.62 → 42.02 | 54.23 → 50.47 | 4 → 1 |
| 1 return | 5.25 → 5.15 | 6.13 → 5.91 | 38.49 → 40.81 | 46.51 → 48.40 | 1 → 1 |
| 2 forward | 6.10 → 6.12 | 7.79 → 7.76 | 41.14 → 41.13 | 50.25 → 50.31 | 1 → 2 |
| 2 return | 5.23 → 5.27 | 6.10 → 6.15 | 39.80 → 37.94 | 48.49 → 46.31 | 1 → 1 |
| 3 forward | 6.03 → 6.04 | 7.49 → 7.46 | 39.97 → 43.83 | 48.82 → 52.25 | 4 → 0 |
| 3 return | 5.25 → 5.11 | 6.09 → 5.63 | 42.96 → 41.01 | 44.15 → 42.31 | 0 → 0 |

This is a consistent cache-churn reduction, not a consistent latency or smooth
120 Hz result. In the candidate diagnostic, the remaining desktop/taskbar
records follow atlas-ready notifications even though every variant sampled by
those roots is unchanged. Notifications currently identify a source, not the
size/DPR variant changed by another owner. That is the next specific redundant
invalidation to investigate; this change leaves the notification contract alone.
The complete before/after screenshots were inspected: titlebar,
search, sidebar/counts, populated icon rows, scrollbars, status, desktop icons
and taskbar remain present and aligned. All three pairs differ on the same
81 pixels inside Glyphs, at most two channel levels; the surrounding desktop
and taskbar are byte-identical. This magnitude matches earlier atlas-order
variation, but these cross-run screenshots are not byte-exact and do not by
themselves establish its cause. The retained-image oracle remains exact.

Artifacts: `/tmp/pc-skia-perf/atlas-lru-{before,after}{1,2,3}*`,
`atlas-lru-diag*`, `atlas-lru-report.txt`, and the earlier `scroll-tail-roots*`.

Validation: lint, format check, typecheck and full tests passed (14,141 passed,
114 skipped, zero failures). The focused display-list/mask/experimental-raster
suite passed 34 tests with 607 assertions; Python driver syntax also passed.
Logs are `/tmp/pc-skia-perf/atlas-lru-{lint,format,types,full-tests,targeted}.log`.
External advisor review of this stage remains pending.

### Notify only owners awaiting the changed atlas variant

The preceding candidate diagnostic isolated the remaining records: an atlas
snapshot for an icon used by Glyphs invalidated the desktop/taskbar owner of
the same URL even when its size/DPR variant had not changed. The cached-window
regression reproduced this: after a 24 px raster converged, completing a 32 px
entry requested another frame and replaced the already-correct raster.

Snapshot notifications now carry source/width/height/DPR variants. Each mask
owner records only variants it actually painted through the fallback route;
matching readiness consumes those pending entries and requests convergence.
Several sizes may be pending for one id. A later sprite draw does not erase
the earlier dependency, because other retained pixels may still be fallback.
Replacement, deletion and disposal clear pending entries. Source restoration
and the retained raster's generation checks are unchanged. The diagnostic
driver labels the notification count `variants` (older artifacts used `sources`).

The candidate attribution capture had zero desktop/taskbar records or
atlas-triggered `SkiaTree.invalidate` calls during the gesture, with complete
scroll travel and zero pending atlas/restore jobs at the end. The three scoring
pairs used baseline `b9917e819` in an isolated worktree, ordinary production
scrolling, fresh sessions in AB/BA/AB order, no attribution flags and no atlas
budget override. Environment and gesture match the previous section: headed
Chrome 156 / ANGLE Metal / M1 Pro / DPR 2, physical 120 Hz, 120 × 10 px events
per direction at about 60/s, two commands in flight. Every run delivered 240
inputs and travelled 1,200 px out and back. No long tasks, incomplete reporters
or incomplete input events occurred in the marked intervals.

Every pair changed desktop/taskbar records **2 each → 0 each**. Atlas work was
identical: 20 evictions, 27 snapshots and 669 fills, with zero pending fills at
capture end. This removes unrelated paint work, not resource preparation.
Phase results below are before → after in milliseconds:

| Pair / direction | CPU mean | CPU p95 | Presented wheel median | Presented wheel p95 | Dropped intervals |
| --- | --- | --- | --- | --- | --- |
| 1 forward | 6.09 → 6.10 | 7.55 → 7.49 | 39.71 → 39.75 | 48.42 → 48.45 | 1 → 0 |
| 1 return | 5.09 → 5.27 | 5.79 → 5.83 | 42.29 → 41.21 | 50.49 → 42.78 | 0 → 0 |
| 2 forward | 5.92 → 6.12 | 7.81 → 7.33 | 41.91 → 38.93 | 50.17 → 47.81 | 7 → 0 |
| 2 return | 5.17 → 5.21 | 5.86 → 5.79 | 43.13 → 38.59 | 44.41 → 46.47 | 0 → 1 |
| 3 forward | 6.08 → 6.17 | 7.56 → 7.45 | 43.87 → 40.90 | 52.26 → 49.76 | 1 → 0 |
| 3 return | 5.21 → 5.40 | 5.91 → 6.24 | 37.66 → 37.92 | 45.10 → 46.76 | 1 → 0 |

Dropped intervals improve in these pairs; wheel tails remain mixed and mean
CPU time does not improve. Counts include idle-tail convergence frames, whose
removal also changes the mean's denominator. This is not a general smoothness
or latency claim. The representative complete before/after screenshots were
inspected for titlebar, search, sidebar/counts, icon rows, scrollbars, status,
desktop icons and taskbar. In all three pairs the only differences are the
clock's changing minute digit (72/122/132 pixels in a 10×17 px box); every
other pixel, including the entire Glyphs window, is byte-identical.

Focused tests preserve one-shot convergence of a real cached window, reject
other-size/DPR notifications, preserve pending dependencies across a draw-time
snapshot, coalesce multiple sizes, ignore duplicate notifications, and clear
deleted/replaced/disposed ids. The regression failed on the baseline and the
35-test display-list/mask/damage suite passes with 400 assertions. Artifacts:
`/tmp/pc-skia-perf/atlas-notify-{before,after}{1,2,3}*`, `atlas-notify-diag*`,
`atlas-notify-report.txt`, and `atlas-notify-{before-test,targeted}.log`.

All repository gates passed: lint, format check, typecheck and full tests
(14,143 unique tests passed after retry, 114 skipped). The parallel run had
one 20 s timeout in the unrelated Wren design-preview mid-boot abort test;
the runner's serial retry passed all 31 tests in that file, including the
timed-out test. There were no remaining failures. Python driver syntax passed too.
Logs: `/tmp/pc-skia-perf/atlas-notify-{lint,format,types,full-tests}.log`.
External advisor sharing is now explicitly authorized. Requests to all three
existing Opus/Fable advisors were delivered, but each returned a provider weekly
quota limit without reviewing the evidence. Review remains pending for that
reason, not permission. This stage does not promote experimental scroll copying
into production or close the broader presentation goal.

### Scroll-copy refresh after the atlas fixes

Three fresh AB/BA/AB pairs compare ordinary production scrolling at `23b628171`
with the existing sampled-dependency copy probe on that same revision. Headed
Chrome 156 / ANGLE Metal / M1 Pro, DPR 2, physical 120 Hz (trace interval
8.333 ms); 120 wheel events of 10 px per direction, target 16.667 ms spacing,
two commands in flight. All six captures delivered 240 events and travelled
1,200 px out and back. Delivered rates were 59.75–60.07/s. Scoring had no
attribution flags, per-copy readback, or screenshot inside the marked interval.
There were no long tasks or incomplete presentation/input reporters.

Ordinary → copy, milliseconds except drops:

| Pair / direction | CPU mean | CPU p95 | Presented wheel median | Presented wheel p95 | Dropped intervals |
| --- | --- | --- | --- | --- | --- |
| 1 forward | 6.44 → 4.01 | 8.02 → 5.23 | 43.79 → 38.51 | 52.32 → 46.23 | 3 → 1 |
| 1 return | 5.16 → 3.79 | 5.74 → 4.16 | 38.92 → 41.62 | 46.93 → 43.71 | 1 → 0 |
| 2 forward | 6.04 → 4.05 | 7.34 → 5.28 | 41.07 → 43.75 | 49.42 → 51.57 | 0 → 1 |
| 2 return | 5.07 → 3.87 | 5.73 → 4.29 | 43.72 → 38.70 | 44.97 → 39.76 | 0 → 0 |
| 3 forward | 6.09 → 4.11 | 7.33 → 5.27 | 43.13 → 41.63 | 52.25 → 49.60 | 0 → 0 |
| 3 return | 5.19 → 3.89 | 5.88 → 4.62 | 43.64 → 40.63 | 45.16 → 41.83 | 1 → 0 |

Copying still saves CPU after removing unrelated root records, but is not a
consistent presentation improvement. Five of six wheel p95 values improve;
pair 2 forward worsens, and pair 1 return's median worsens. Overall dropped
intervals are 4/0/1 → 1/1/0. Extra forward resource frames also change the
per-frame denominator: active-input CPU draw counts are 120/122/122 →
154/143/140. Summing CPU duration over that same first-to-last-input interval
still improves, 779/742/751 → 608/578/565 ms (22–25%). Return counts remain
119 in both arms, with totals 616/604/624 → 443/452/454 ms (25–28%).

Active-input display-frame rates rise from 60.0/61.0/61.0 to
76.6/71.4/69.3 Hz forward, while return stays 59.2–59.6 Hz. These are all
display updates, including resource paints; they do not establish more distinct
scroll positions or 120 Hz scrolling. CPU draw-start gap p95 remains roughly
21–23 ms in both arms. These interval selections have presentation-latency
edge bias and are not input-to-frame identity joins.

The copy runs used 235/232/232 copies, 38/30/27 reuses and 8/9/9 full paints.
Each had seven sampled-atlas dependency fallbacks; the other full paints were
initialization or changed inputs. Two raster surfaces account for 12,300,288
bytes (11.73 MiB) in this fixture. That remains experimental allocation, not
an integration with the production picture budget.

A separate headless GPU correctness run checked 90 copies and 13 reuses during
800 px out-and-back travel, all byte-identical to a fresh full render. Headless
is a correctness control, not a physical 60 Hz score. Each headed scoring run
then checked its final retained reuse against a fresh GPU render after capture:
all three were byte-identical. Cross-session ordinary/copy screenshots differ
at 45/54/54 Glyphs pixels by at most 1/2/2 levels, plus the advancing clock.
The within-session exact checks distinguish these from accumulated copy error;
the cross-session differences are not claimed byte-exact or newly attributed.
Representative ordinary/copy and oracle screenshots were visually inspected:
titlebar, search, sidebar counts, complete visible grid, scrollbars, status,
desktop icons and taskbar are present.

Decision: keep the probe experimental. The CPU reduction merits a generic
eligibility investigation, but these pairs do not justify enabling it for all
windows. Production still needs proven handling of stationary backgrounds and
overlaps, transformed/rounded clips, live surfaces, scrollbar geometry,
resource generations, hit geometry, allocation failure and budget/lifecycle
accounting. No app-name special case or general smoothness claim follows from
this fixed fixture. Advisor review was requested with authorization and could
not run because of the provider quota; no endorsement is implied.

Artifacts: `/tmp/pc-skia-perf/copy-refresh-{standard,copy}{1,2,3}*`,
`copy-refresh-verify*`, `copy-refresh-pairs.log`, and `copy-refresh-report.txt`.

### Copy eligibility: stationary pixels are a demonstrated correctness gap

The fixed Glyphs fixture was insufficient to prove copying from a finished
window image. New CPU raster pixel cases run against the preceding probe
(`0af9bfc1d`) show real differences: a stationary scroller gradient has maximum
channel delta 14, an ancestor gradient 11, an overlapping sibling 220, a
rounded viewport 186, a partial ancestor clip 186 and a transformed ancestor
186. The rows are translucent, making the unmoving backdrop observable.
Adjacent chrome and a group-opacity control happened to match in these
particular cases; their conservative exclusions are not claimed proven errors.

The experimental probe now falls back for those known hazards and live
surfaces, retaining reason/node/geometry diagnostics. Eight negative cases
verify fallback and final pixel parity with the ordinary renderer. Nine
positive DPR/policy cases retain the copy/reuse, atlas-generation, offscreen
change and lifecycle checks. Their scroller now has a 4 px gap from chrome;
the original adjacent placement remains a separate rejection/parity case.
This avoids weakening an extent just to make a benchmark eligible. All 17
tests pass with 353 assertions; the eight new cases fail on the prior probe
(six for pixel differences, two for missing conservative fallback).

Two headless browser diagnostics, with 400 and 200 px out-and-back travel,
confirmed the guard's effect on the real Glyphs scene. The first had 77 full
paints, zero copies: 76 stationary-pixel fallbacks plus initialization. The
second identifies the toolbar box: layout bottom 62, conservative extent
bottom 64, scroll client top 62. Its 2 px fringe intersects the copy rectangle.
This is a conservative overlap, not evidence the toolbar visibly bleeds there.
The matched headless ordinary/fallback screenshots are byte-identical over
the complete Glyphs window; the only full-screen differences are 235 clock
pixels. Titlebar, filter field, sidebar/counts, complete visible rows,
scrollbars, status, desktop icons and taskbar were inspected. An earlier
comparison against a headed image differed broadly and was discarded as an
unmatched environment comparison. These diagnostics are not timing scores.
A short sampled-policy browser run also confirmed the explicit rejection path:
it saved its JSON, trace and screenshot, then reported zero eligible copies
with the toolbar geometry rather than timing out waiting for verified reuse.

The next experiment should repaint stationary intersections and their shifted
footprints while copying the remaining interior. A nonuniform backdrop that
covers the whole viewport still requires a full paint (or a separate content
layer). Measure the extra partial-paint cost before choosing a production
design. Passing the known-hazard guard still does not prove general eligibility,
cache budgeting, allocation recovery or hit-geometry lifetime. Production
rendering is unchanged, and the broad smooth-presentation goal stays open.

Lint, typecheck, formatting and the focused test suite passed; Python driver
syntax and `git diff --check` passed. The full repository suite was not rerun
for these experiment-only changes. Advisor review is still unavailable due to
the already reported provider quota; no endorsement is claimed.
Artifacts: `/tmp/pc-skia-perf/copy-hazards-{before-final,after,types,lint}.log`,
`copy-hazards-{browser,detail,control}*`.
The expected rejection is recorded in `copy-hazards-reject*`.

### Repair stationary intersections: CPU saving survives, pacing does not improve consistently

The probe now repairs a bounded stationary subtree at both its fixed position
and the destination of its copied old pixels. Source extents are intersected
with the viewport before translation, so pixels never copied cannot create
false displaced regions. Repairs snap outward to physical pixels and merge
without increasing union area. The exposed strip is part of the same list;
the scrollbar is separate. Eight rectangles and half the viewport's summed
area cap the work, otherwise the probe paints fully. Nonuniform ancestor
fills, rounded/partial clips, transforms, ancestor effects and live surfaces
retain their full fallback. Changed stationary state does too. This remains
experimental and outside the production cache budget/lifecycle.

The CPU oracle covers siblings in front of and behind translucent content,
fractional edges, opacity and shadows at DPR 1 and 2, plus the earlier
negative cases and DPR 1/1.5/2 copy/reuse matrix. Geometry checks exercise a
displaced top fringe, L-shaped damage, source clipping, device rounding and
cost limits. All 38 focused tests pass with 510 assertions. A separate headless
WebGL oracle over 800 px out and back verified 90 repaired copies and 10
reuses against full GPU paints, all byte-identical. Every copy repainted three
rectangles in the viewport plus the scrollbar; its eight full paints were
initialization, an input change and six sampled-atlas transitions.

Three fresh AB/BA/AB pairs compare ordinary production rendering with repaired
copying on the same code. Headed Chrome 156 / ANGLE Metal / M1 Pro, DPR 2,
1440×900 CSS / 2880×1800 backing, physical 120 Hz (8.333 ms trace interval).
Each direction received 120 wheel events of 10 px, target 16.667 ms spacing,
at most two commands outstanding. All six delivered 240 inputs and travelled
1,200 px out and back. Delivered rates were 59.73–60.25/s. No attribution flags,
per-frame readbacks, screenshots, tests or trace parsing overlapped scoring.
There were no long tasks or incomplete input/presentation reporters.

Ordinary → repaired copy, milliseconds except drops:

| Pair / direction | CPU mean | CPU p95 | Presented wheel median | Presented wheel p95 | Dropped intervals |
| --- | --- | --- | --- | --- | --- |
| 1 forward | 6.08 → 4.67 | 7.44 → 6.55 | 37.66 → 41.96 | 46.48 → 51.11 | 1 → 3 |
| 1 return | 5.14 → 4.35 | 5.76 → 5.78 | 42.53 → 43.72 | 50.66 → 44.63 | 0 → 0 |
| 2 forward | 6.09 → 4.65 | 7.63 → 6.52 | 38.01 → 39.87 | 47.07 → 48.64 | 0 → 0 |
| 2 return | 5.13 → 4.32 | 5.73 → 5.22 | 40.33 → 37.82 | 48.77 → 45.80 | 0 → 0 |
| 3 forward | 6.07 → 4.78 | 7.42 → 7.04 | 43.73 → 40.61 | 46.50 → 49.34 | 1 → 1 |
| 3 return | 5.21 → 4.45 | 5.99 → 6.01 | 36.86 → 39.66 | 44.98 → 40.84 | 0 → 0 |

Summed CPU draw duration during the first-to-last-input interval fell
777/764/782 → 626/633/635 ms forward (17–20%) and
619/609/628 → 512/521/519 ms return (15–17%). The saving survives the changed
denominator: forward draws rose 127/124/127 → 136/137/133; return draws stayed
119 except candidate pair 2's 120. Active-input display rates rose from
62.0–63.5 to 66.6–68.6 Hz forward, while return remained about 59–60 Hz.
Resource updates count in these rates; they do not prove more scroll positions
presented. CPU draw-gap p95 stayed around 22–24 ms and is not a presentation
gap. Interval selection retains the previously documented latency edge bias.

Candidates made 229/231/231 repaired copies, 23/23/18 reuses and 12 full paints
each (ten sampled-atlas transitions, initialization and one input change).
Each copy repainted three viewport rectangles; the two surfaces remain
11.73 MiB, excluding extra backend storage. All three post-capture checks of
the scored retained image against a fresh GPU render were byte-identical.
Cross-session screenshots differ at the same 27 Glyphs pixels by one channel
level in each pair (one 1×34 px column), with all other desktop pixels exact.
That is not an exact cross-session claim or a new attribution of its cause.
Representative before/after and oracle images were inspected for complete
window chrome, filter, sidebar/counts, visible grid, scrollbars, status,
desktop icons and taskbar.

Decision: do not integrate this copy design into production on these results.
It saves CPU, but forward wheel p95 worsens in every pair, return p95 improves
in every pair, and dropped intervals are 1/0/1 → 3/0/1. Retain the tested repair
mechanism as a diagnostic; another copying micro-optimization is not presently
the highest-impact route to consistently smooth presentation. The next
investigation should separate presentation timing from paint cost on the
current ordinary renderer. This does not declare the broader goal achieved.
Advisor review remains unavailable at the previously reported provider quota.

Lint, formatting, typecheck and the focused tests passed; no production code
changed and the full repository suite was not repeated. Artifacts:
`/tmp/pc-skia-perf/copy-repair-{standard,repair}{1,2,3}*`, `copy-repair-verify*`,
`copy-repair-{pairs,tests,types,lint,format}.log`, and `copy-repair-report.txt`.

### Current presentation topology: a smaller compositor stage, uneven end-to-end gains

The direct-presentation probe was rerun on `0b351d2b0`, using ordinary window
painting, after the atlas and loading fixes. Three fresh copy/direct pairs
alternate AB/BA/AB. Both arms perform the same two viewport resizes before
scoring. The direct arm attaches the existing GL backing beneath the transparent
input canvas and omits both clear and copy; it remains a diagnostic, without
the desktop capture/recovery contract needed for production.

Environment: headed Chrome 156, ANGLE Metal / Apple M1 Pro, ten reported cores,
DPR 2, 1440×900 CSS and 2880×1800 backing, physical 120 Hz with an 8.333 ms
trace interval. Each settled run receives 120 wheel events of 10 px in each
direction at a target 16.667 ms cadence, with at most two commands outstanding.
All six delivered 240 inputs and travelled 1,200 px each way. Actual input
rates were 59.75–60.03/s. No long tasks, visibility changes or incomplete
input/presentation reporters occurred. No profiling, verification readbacks,
screenshots, tests or trace parsing overlapped scoring. Direct probe counters
confirmed two replacement backings and 317/320/322 matched omitted clears and
copies (cumulative since installation, including the unscored opening).

Copy → direct, milliseconds except drops:

| Pair / direction | CPU draw mean | Presented wheel median | Presented wheel p95 | Draw-to-swap median | Dropped intervals |
| --- | --- | --- | --- | --- | --- |
| 1 forward | 6.23 → 5.96 | 41.19 → 36.67 | 50.50 → 50.73 | 3.44 → 0.85 | 2 → 1 |
| 1 return | 5.18 → 5.13 | 40.82 → 38.93 | 49.25 → 40.10 | 3.66 → 1.18 | 0 → 0 |
| 2 forward | 6.04 → 5.92 | 39.63 → 40.67 | 48.33 → 49.53 | 3.37 → 1.21 | 2 → 3 |
| 2 return | 5.13 → 5.02 | 39.49 → 38.06 | 47.81 → 39.25 | 3.65 → 1.20 | 0 → 0 |
| 3 forward | 6.09 → 6.04 | 42.95 → 37.18 | 52.23 → 45.17 | 3.37 → 1.03 | 9 → 3 |
| 3 return | 5.12 → 5.02 | 42.07 → 41.36 | 49.81 → 42.88 | 3.68 → 1.28 | 0 → 0 |

Draw-to-swap is `StartDrawToSwapStart` from **presented** wheel events, not a
GPU timer query. Its median falls consistently by 2.16–2.59 ms. Submission to
presentation medians also fall: 16.90/16.73/17.02 → 15.49/15.91/15.33 ms forward,
and 18.25/18.83/18.67 → 16.34/16.55/16.41 ms return. The adjacent
`BufferReadyToLatch` wait grows in every direction, absorbing part of the saved
work. Main-update feedback medians remain about 27.5 ms in both arms. Presented
event counts are 97/97/105 → 92/99/102 forward and 118/118/119 in both return
arms; end-to-end quantiles are therefore not event-identity pairs. Earlier
stages, including generation-to-browser delay, also vary between sessions.

The new `displayFeedback` metric groups presented reporters by display id and
measures gaps between unique termination timestamps. It rejects conflicting
timestamps rather than choosing one. Across these runs there are no conflicts;
forward coincident-id counts are 0/1/0 copy and 3/4/3 direct, with none on return.
Some distinct forward timestamps are only 1 µs apart; they are retained, not
rounded to a guessed refresh grid. Within the first-to-last-input interval,
feedback gap median is approximately 16.667 ms throughout. Gap p95 stays about
25 ms in eleven of twelve directions; direct pair 3 forward is 16.667 ms.
The largest gap is 33.333 ms in direct pair 2 forward. These are feedback
timestamps, not physical scanout or a count of distinct scroll positions.
They show why the near-60 average update rate alone is not a smoothness proof.

All three complete desktop comparisons are byte-identical outside the changing
taskbar clock (94/225/116 differing clock pixels). Representative before and
after screenshots were inspected: filter, sidebar and counts, grid, scrollbar,
status, window chrome, desktop icons and taskbar are complete.

Conclusion: removing the copy has a consistent compositor-work benefit and
better return-scroll latency tails. It neither establishes a mandatory extra
vsync nor fixes the 25 ms feedback-gap tail. Forward latency and drop counts
remain mixed, including the nine-drop copy run retained above. This supports
considering a production direct layer as a bounded compositor-cost change,
with capture, resize, software fallback and context recovery proved separately;
it does not support calling the renderer consistently smooth yet. Main-thread
scheduling and content-update cadence remain separate work.

The metric's tests cover recycled reporter ids, forks, multiple surfaces,
coincident ids, conflicting timestamps across an interval boundary, empty/single
populations, and exclusion of post-input feedback from the active interval.
The focused trace suites pass 17 tests / 92 assertions; lint, formatting and
typecheck pass. Production rendering is unchanged, so the full repository suite
was not repeated for this tooling stage. Both existing Opus and
Fable advisors were asked to review this stage and again returned provider
quota errors; no external approval is claimed. Artifacts:
`/tmp/pc-skia-perf/current-topology-{copy,direct}{1,2,3}*`,
`current-topology-{report,feedback}.txt` and `current-topology-tests.log`.

### Direct desktop layer candidate: correct pixels, failed Sheet pacing gate

The lifecycle-complete candidate is preserved locally at `af0d3a1a8`
(`perf/skia-direct-layer-experiment`), based on `9f9b2f465`. It is **not enabled
on this branch**. The ordinary desktop keeps copy presentation. The candidate
removes the copy from the browser desktop only; embedded canvases keep their
existing presentation path. A stable transparent canvas owns input, while a
sibling canvas presents the Skia backing. Capture reads that visible backing.

The candidate passed its correctness checks before scoring:

- The real-browser lifecycle driver checked initial GPU presentation, viewport
  resize, forced WebGL loss/restoration, forced software fallback, a return to
  GPU, and pointer focus followed by typing into Glyphs. Each of those six
  states checked pixel and bitmap capture at scales 1, 0.75 and 0.5, including
  delayed PNG encoding: **36 exact capture comparisons**. The retained text
  field contained `arrow`; the input canvas remained transparent, with zero
  frame copies to it. Capture was unavailable during context loss.
- Unit coverage checks ownership and disposal order, acquisition failures at
  each GPU step, software fallback, replacement diagnostics, failed attachment,
  cleanup after native disposal errors, and the unchanged embedded-copy path.
  The focused presentation/embedded suites passed 12 tests / 89 assertions.
- Lint, formatting and typecheck passed. The full suite passed 14,151 tests,
  with 114 skips and zero failures. The final diagnostics metadata refinement
  was followed by the focused tests and static gates.

This does not promise preservation of the last visible frame while a context
is lost: the visible GL canvas can clear, unlike the old copied 2D image.
Recovery and capture availability were verified. No advisor approval is
claimed; the existing advisors remained unavailable at their provider quota.

Three fresh before/after Glyphs pairs and then three Sheet pairs used AB/BA/AB
order per workload. The extra two Sheet pairs were added because its first pair
showed worse feedback gaps. Baseline and candidate ran the same ordinary wheel
driver, with no presentation or raster probe. Environment: headed Chrome 156,
ANGLE Metal / Apple M1 Pro, ten reported cores, physical 120 Hz, DPR 2,
1440×900 CSS / 2880×1800 backing. Each run delivered 240 inputs, moving 1,200 px
forward and back at a target 60 inputs/s with two commands permitted in flight.
All travel checks passed. All twelve runs had zero long tasks, incomplete
input/presentation reporters, and console warnings/errors. Verification,
screenshots, tests and trace parsing did not overlap the scoring intervals.

Copy → direct layer, milliseconds except dropped intervals. Feedback-gap p95
uses the first-to-last-input interval; wheel latency uses presented events.

| Workload / pair / direction | CPU draw mean | Wheel median | Wheel p95 | Draw-to-swap median | Feedback-gap p95 | Dropped intervals |
| --- | --- | --- | --- | --- | --- | --- |
| Glyphs 1 forward | 6.17 → 6.00 | 39.36 → 42.32 | 47.88 → 44.32 | 3.28 → 0.91 | 25.00 → 16.67 | 0 → 1 |
| Glyphs 1 back | 5.17 → 5.05 | 38.49 → 36.82 | 39.56 → 44.38 | 3.60 → 1.21 | 16.67 → 25.00 | 0 → 0 |
| Glyphs 2 forward | 6.03 → 5.94 | 43.91 → 40.87 | 52.26 → 49.77 | 3.53 → 0.95 | 25.00 → 16.67 | 1 → 2 |
| Glyphs 2 back | 5.16 → 4.99 | 38.59 → 41.05 | 47.26 → 42.02 | 3.74 → 1.21 | 25.00 → 25.00 | 1 → 0 |
| Glyphs 3 forward | 6.12 → 5.90 | 40.67 → 43.69 | 49.25 → 45.32 | 3.41 → 0.96 | 25.00 → 16.67 | 4 → 3 |
| Glyphs 3 back | 5.09 → 5.09 | 41.19 → 41.39 | 50.30 → 42.90 | 3.71 → 1.26 | 25.00 → 25.00 | 0 → 1 |
| Sheet 1 forward | 5.66 → 5.66 | 41.46 → 40.97 | 42.90 → 42.44 | 3.59 → 1.03 | 16.67 → 25.00 | 2 → 1 |
| Sheet 1 back | 5.17 → 5.12 | 40.98 → 39.05 | 42.59 → 39.95 | 3.58 → 1.04 | 16.67 → 25.00 | 0 → 0 |
| Sheet 2 forward | 6.00 → 5.76 | 37.16 → 38.36 | 44.67 → 45.21 | 3.38 → 1.08 | 16.67 → 25.00 | 0 → 2 |
| Sheet 2 back | 5.28 → 5.17 | 42.78 → 41.58 | 43.98 → 43.87 | 3.60 → 1.05 | 16.67 → 25.00 | 0 → 0 |
| Sheet 3 forward | 5.78 → 5.77 | 41.45 → 40.40 | 43.14 → 41.55 | 3.62 → 1.05 | 16.67 → 25.00 | 1 → 1 |
| Sheet 3 back | 5.22 → 5.22 | 40.32 → 41.22 | 40.82 → 42.62 | 3.59 → 1.06 | 16.67 → 25.00 | 0 → 0 |

The compositor-stage saving repeats in every direction (2.30–2.58 ms), while
main-update feedback stays about 27.5 ms. Glyphs forward feedback-gap p95
improves, but Sheet goes from 16.667 to approximately 25 ms in **all six
directions**. Sheet's input delivery remains approximately 60/s, and its
feedback groups have no conflicting timestamps. This is a repeatable change
in browser feedback pacing, not a physical-scanout measurement. It is enough
to withhold a default change whose goal is consistent smoothness. Lower
compositor work and some lower input-latency quantiles do not cancel that gate.

All six complete desktop screenshot pairs are byte-identical outside the
changing clock; Sheet pair 2 is identical everywhere. The first four pairs
have 116/104/72 Glyphs clock pixels and 122 Sheet clock pixels differing.
Representative images were inspected: Glyphs has the filter, sidebar/counts,
grid, scrollbar, status and window chrome; Sheet has the toolbar, formula bar,
selected cell, row/column headers, data, both scrollbars and status. Desktop
icons and the taskbar are complete in both arms.

The next question is why replacing the presentation surface changes feedback
cadence despite less compositor work. It needs a trace comparison of matched
input delivery, main-frame scheduling and submission/latch timing, with an
independent content-progress check before calling feedback gaps visible jank.
The production switch is withheld, and the broader smoothness goal remains
open. Reproduce the candidate from its local experiment commit rather than
reinstalling a partial monkey patch.

After restoring the default, a fresh browser session confirmed GPU copy
presentation, a nonblank half-scale desktop capture and the complete Glyphs
window. Lint and formatting passed again for the results-only change.

Artifacts: `/tmp/pc-skia-perf/direct-layer-{glyphs,sheet}-{before,after}{1,2,3}*`,
`direct-layer-lifecycle6*`, `direct-layer-{report,pixels}.txt`,
`direct-layer-final-table.md`, `direct-layer-{full-tests,tests,lint,format,types}.log`
and `direct-layer-candidate.patch`. The lifecycle driver and pixel verifier
are included in the experiment commit.
