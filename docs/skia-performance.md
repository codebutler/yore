# Skia performance laboratory

Measure work before changing cache or invalidation policy. The renderer has CPU
CanvasKit, browser CanvasKit, and native host paths; their numbers are not
interchangeable. Keep the backend, display scale, machine, workload, and revision
with every result. A synchronous `surface.flush()` measures submission overhead,
not GPU completion or input-to-photon latency.

## Repeatable CPU workloads

```sh
bun run bench:skia --samples 120 --output /tmp/skia-before.json
bun run bench:skia --samples 120 --output /tmp/skia-after.json --compare /tmp/skia-before.json
bun scripts/renderer/compare-performance.ts --before /tmp/pc-skia-baseline --after . --out /tmp/skia-ab --runs 3 --samples 120
bun run bench:skia --scenario sheet --scale 2 --samples 120 --output /tmp/skia-sheet-2x.json
bun run bench:skia --scenario sheet --inactive --samples 120 --output /tmp/skia-sheet-inactive.json
bun --cpu-prof --cpu-prof-dir=/tmp scripts/renderer/benchmark.ts --scenario sheet --samples 240 --output /tmp/skia-profile-run.json
bun scripts/renderer/profile-summary.ts /tmp/CPU.REPLACE.cpuprofile
```

`--help` lists options. Output contains raw samples, nearest-rank median/p95/p99,
mean/min/max, environment and revision, text handles and window raster bytes.
The comparison rejects incompatible environments, workload versions, sample
counts and warmups. Timings are advisory, not universal CI thresholds. The comparison runner verifies identical harness files and alternates AB/BA
process order across at least three runs. Prepare both worktrees with identical
measurement tooling (including profiler instrumentation when comparing code
that predates it), leaving their renderer implementations distinct. It preserves
each run and reports median-of-process-medians plus individual min/median/p95.
Repeat on the same otherwise quiet machine;
never run benchmarks concurrently with tests, builds or other benchmarks. Keep
raw JSON and profiles outside the repository. CPU profiles include startup and
between-frame task work: use warmed timing samples for speedup claims.

| Scenario | Work per step | Guard / observable |
| --- | --- | --- |
| idle | Recompose a real retained window | Zero layout, painter or paragraph rebuilds; one reused raster |
| paint | Toggle one row's opacity | Partial raster damage required |
| text | Edit a visible label | New text measured; partial raster damage required |
| resize | Set frame geometry to alternating widths | Each frame must change actual frame width |
| scroll | Move a 240-row retained list | Every step must move |
| sheet | Move the real 100-row Sheet | Virtualized scene and shaping work |
| many-windows | Compose eight real unchanged windows | Eight reused rasters; no layout/paint/shaping |
| bulk | Replace 2,000 visible colored tiles | Stress full records/direct paint and structural layout |
| drag | Move a 240-row window by integral device pixels | Position changes; layout/paint counters expose unnecessary rebuilds |
| drag-fractional | Move that window by 1.5 CSS pixels | Sampling-phase changes remain correct; local layout stays reusable |

The idle cases measure the cost **when a composition is requested**, not the
host's idle scheduler. These are deterministic widget workloads, not full app
startup or worker round-trip benchmarks. Every root is an actual application Window, not a bare Box/Sheet (which uses
a different display-list path). Worker layout and text rasterization are
explicitly absent and recorded in metadata; this synchronous configuration
is useful for CPU work attribution but differs from the browser. The windows
share one real surface, submitted
once per frame. `update` and `draw` partition synchronous time; `layout` is a
nested measurement and must not be added to them. Work counters are always on
in this harness and add some instrumentation overhead.

The harness yields between frames, outside the measured section. Production
builds picture damage indexes in the next task; a tight loop that never yields
would bypass that behavior. Consequently the synchronous duration excludes
that deferred index work and the wait. Inspect the CPU profile and browser
trace as well as the synchronous duration when evaluating damage changes.

Scroll follows a triangular wave through rows 0–40. The old monotonically
increasing Sheet benchmark reached the bottom and began reporting cheap no-op
frames as scrolling; it now uses the same bounded workload and fails if a step
is clamped. Do not compare historical monotonic-scroll results with this version.

## Live CPU frame traces

After the Skia desktop's first draw, DevTools or `agent-browser eval` can use:

```js
yoreSkiaPerformance.start();
// Interact: type, scroll, drag, resize, open/close windows.
yoreSkiaPerformance.stop();
JSON.stringify(yoreSkiaPerformance.trace());
```

Load the JSON in a local Chrome/Perfetto trace viewer. The ring holds the most
recent 240 frames; starting clears it, stopping freezes it. `frames()` returns
structured samples without clearing. To capture startup, set
`localStorage['yore.skia.performance'] = '1'` before reloading. The profiler does
not request frames, print per-node logs, record text, or retain widget objects.
Desktop samples now cover acquisition, CPU observation, composition, optional
frame-end patch repaint, submission, effects, post-draw hooks and host presentation.
The `cursor` phase is nested inside `present`: do not add those durations together.
Scheduled frames include callback delay on the scheduler's own clock; explicit
`drawNow` frames leave it absent. Standalone `drawSurface` calls remain `renderer`
samples, while calls inside a desktop frame contribute to one `desktop` sample.
Host presentation still measures issuing work, not GPU completion. Samples also
include recorded/reused/damaged/direct/allocation-failed picture
counts. Each root also has a window/display-list kind and per-outcome counters;
held windows are explicit and repeated regional draws remain separate counts.
Observation includes pre-composition bookkeeping such as text frame setup.
Skipped and throwing frames have separate outcomes. The total also
includes bookkeeping and worker-frame delivery outside the named phases.

## Browser callback and compositor captures

Import the bounded capture in an isolated, booted browser through agent-browser:

```js
const { captureBrowserPerformance } = await import('/scripts/renderer/browser-performance.ts');
await captureBrowserPerformance({ frames: 120, warmup: 12, refreshHz: 60, label: 'idle-control' });
```

Pass a synchronous `step(frame)` to drive a deterministic semantic workload.
It runs during warmup as well as measurement. `scrollTo` and `setGeometry` exercise
renderer throughput; they bypass input routing and the drag gesture. Test real
pointer input separately. This harness requests heartbeat callbacks, so an idle
capture does not measure idle wakeups or power consumption.

The report keeps browser rAF timestamps **and actual callback arrivals**, step
start times/durations, full desktop samples, long tasks and visibility changes.
Do not align updates and draws by array index: rAF callbacks execute in registration
order, and drawing can precede a step in the same callback round. In particular,
callback delay can already include drawing; adding it to CPU draw time double-counts
work. Neither callback cadence is proof of display presentation.

Environment metadata includes the actual presentation backend and backing pixel
dimensions. With `bunx agent-browser set viewport 1440 900 2`, verify both DPR 2
and a 2880×1800 backing; reload after changing emulated DPR if needed. A scratch
WebGL context alone would not prove that the desktop avoided software fallback.
Hidden captures are rejected at startup; discard any run with visibility changes
or a wrapped renderer ring when evaluating complete-frame accounting.

For compositor evidence, surround exactly one capture with
`bunx agent-browser --session NAME trace start` and
`bunx agent-browser --session NAME trace stop /tmp/skia-trace.json`, then run:

```sh
bun scripts/renderer/browser-trace-summary.ts /tmp/skia-trace.json
```

User Timing marks restrict the summary to the warmed capture interval. Chrome's
PipelineReporter counts can contain separate main/compositor reports for the same
frame; they are not a dropped-frame percentage. The `presentation` summary pairs
recycled async ids by time and groups reporters by losslessly parsed 64-bit
`display_trace_id`, separately for each layer-tree host. It selects reporters
whose termination/presentation is inside the warmed interval. A forked partial
report follows an impl-only frame while its original follows the main update to
its eventual presentation. See Chromium's [reporter](https://github.com/chromium/chromium/blob/main/cc/metrics/compositor_frame_reporter.cc)
and [controller](https://github.com/chromium/chromium/blob/main/cc/metrics/compositor_frame_reporting_controller.cc).

The summary reports unique display ids, mixed main/partial groups, presentation
latency, rAF animation time and observed main-update lag in frame sequences.
Observed lag is a lower bound: an all-only group cannot prove no newer update
was missed. Missing display ids, incomplete reporters and invalid timing fields
are counted explicitly. Neither these metrics nor headless cadence establish
physical-display FPS. Thread spans are inclusive wall durations, including waits,
and nested spans must not be summed. They are not GPU hardware execution timers.
Keep the original trace for causal analysis.

Interpret latency as BeginImplFrame → presentation feedback (offscreen compositor
presentation under headless), not photon time. `animateMs` includes every rAF
callback, including the harness update. `mainScheduleDelayMs` measures the
BeginMainFrame IPC handoff, not the harness's timestamp-to-callback delay.
Termination-based selection includes work begun before the interval and excludes
work still in flight at its end; use steady-state captures. Treat nonzero
`incompleteReporters` as a warning that pairing is incomplete and the summary
needs inspection. Multi-surface grouping is designed into the key but only a
single-host trace has been validated here. Lossless numeric ids require JSON.parse
source-text access, verified in the repository's Bun runtime; unsupported runtimes
fail explicitly instead of silently rounding ids.


Existing complementary diagnostics remain useful:

- `yore.skia.pictureDebug`: raster outcomes, memory, and cache on/off comparison.
- `yore.skia.damageVerify`: compare partial repaint against a full raster.
- `yore.skia.layoutPhaseDebug`: split layout engine, size and visibility observers.
- `yore.canvas.clockDebug`: host frame-clock stalls; see `.claude/rules/freeze-diagnosis.md`.
- `scripts/bench-window-budget.ts`: attribution overhead with ledger off/on/detail.
- `scripts/renderer/terminal-benchmark.ts`: terminal-specific paint workload.

Use the repository-pinned `bunx agent-browser` for browser driving. Always use
`?user=Perf&saver=0&welcome=0&renderer=skia`, an isolated session, and deterministic
viewport/state. Verify a complete screenshot against the pre-change revision,
then test input, clipping, transforms, DPI and damage. Enable software GL only
when needed and record it in the report. Never call software-GL numbers native
GPU performance.

## GPUI reference and decisions

Read-only source clone: `/tmp/pc-skia-zed-reference`, Zed revision
`ba63a022c9a22ca66d68ef2a8f0bb9b5b0a9984d` (2026-10-31 checkout).
Recreate with `git clone https://github.com/zed-industries/zed.git`, then check
out that revision. No Zed source is vendored into Yore.

- [FrameTiming and DrawPhases](https://github.com/zed-industries/zed/blob/ba63a022c9a22ca66d68ef2a8f0bb9b5b0a9984d/crates/gpui/src/profiler.rs): distinguish invalidation, drawing phases, submission and presentation. The new Yore collector covers CPU draw phases only; it deliberately makes no display-latency claim.
- [Window invalidation and reuse](https://github.com/zed-industries/zed/blob/ba63a022c9a22ca66d68ef2a8f0bb9b5b0a9984d/crates/gpui/src/window.rs): dirty views coalesce work, and `reuse_prepaint`/`reuse_paint` preserve prior frame work. Yore already retains layout and raster pictures; guard clean-frame work before adding more caching.
- [Text layout caches](https://github.com/zed-industries/zed/blob/ba63a022c9a22ca66d68ef2a8f0bb9b5b0a9984d/crates/gpui/src/text_system/line_layout.rs): generation-aware, current/previous-frame reuse. Yore already pins its active paragraph working set; preserve bounded resource ownership and font invalidation.
- [Scene](https://github.com/zed-industries/zed/blob/ba63a022c9a22ca66d68ef2a8f0bb9b5b0a9984d/crates/gpui/src/scene.rs): retained ordered primitives. GPUI's direct GPU batching is a different rendering architecture; copying its batching into CanvasKit without measurement would duplicate work Skia already owns.

## Optimization and correctness boundaries

Full paints of large, non-animating trees with a nonzero scroll offset can reject a subtree against the
current canvas clip using conservative paint extents. The tree supplies its
revision-cached extent map. Unscrolled fresh records keep their deferred index
build; the optimization must not add an O(n) extent walk there. Nested overflow/window-body clips are already on
the canvas before children are visited; transformed or animated extents stay
unbounded. Active animation state forces the full walk. Regional repaint clips
are explicitly marked as damage, not visibility, so they cannot suppress frame
callbacks for media elsewhere in the visible window. Existing sparse damage
paints retain their own culling path.

The pixel oracle compares rejection against an unculled full paint, at scales
1, 1.5 and 2, with nested viewport clipping, transforms, shadows, and animated
controls. Separate oracles exercise production window and display-list paths
and a real layout worker reply. A regional repaint keeps the full walk. Square backgrounds avoid
radius normalization, and identity transforms avoid a JS/Wasm matrix call.

Composed glyph extents use the same layer and badge geometry as the painter,
including oversized artwork, shadow/halo reach and a sync badge's rotating
symbol. The widget box alone is not a bound on authored glyph metrics. Both
own-node damage and subtree extents share this calculation; edge pixel tests
cover overflowing glyphs through an unclipped parent at scales 1, 1.5 and 2.

Both Opus and Fable reviewed the design. Their independent discovery that the
first harness used the display-list branch led to replacing it with Window
roots and hard cache-outcome guards. Opus's follow-up caught the distinction
between damage and visibility clips; Fable's resize guard caught a no-op frame
resize. Those discarded measurements are not desktop-window baselines.

[Recorded measurements from this session](skia-performance-results.md) include
the per-process values and noise caveats.

## Next measurement matrix

The suite is a foundation, not a claim that every renderer path is fast.
Prioritize by measured p95 and work counts:

1. Browser/native: input-to-frame queue delay, present latency, frame pacing at
   60/120 Hz, and truly idle CPU/wakeups. Pair host frame-clock and renderer traces.
2. Real application-window drag/resize with overlap, shadows, menus, mirrors,
   a worker canvas, and one busy neighbor. Distinguish raster reuse from effects
   composition and worker mailbox delay.
3. Long rich paragraphs, editor selection/typing, terminal scroll, many visible
   unique labels, font/scale/theme changes, and cache pressure. Check bounded
   native handles and correct invalidation, not just cache hit rate.
4. Profile paint-only layout and damage indexing before changing classification.
   Interaction styling and scroll geometry can make an apparently paint-only
   patch affect layout; retain conservative fallback and pixel-oracle tests.

Use operation-count assertions for stable regression gates, real pixel tests
for correctness, and repeated local timing for optimization acceptance.

Workload v5 activates the last window by default. Always measure `--inactive`
also when changing composition: background windows apply group opacity, which
can dominate CPU raster cost. The comparison runner forwards `--inactive` and
rejects mixed activation policies. Results from earlier workload versions are
historical inactive-window measurements, not active-window throughput.

Browser-driver caveat found with agent-browser 0.38.2: `mouse wheel 88` delivered
client coordinates (0,0), even after `mouse move 300 300` and in a batch. `scroll`
did not deliver a wheel event. For the one native-wheel verification we documented
that gap, used CDP `Input.dispatchMouseEvent` with explicit x/y on the existing
isolated test page, and returned to agent-browser for inspection/screenshots.
Check event coordinates before interpreting a zero-layout wheel probe. Do not
replace the normal browser driver with a separate automation stack.

## Browser pipeline controls and GL census

`presentation-control.html` is a standalone, self-driven control with `mode=2d`,
`mode=gl-direct` or `mode=gl-copy`, and `preserve=0|1`. Open it with agent-browser
at the same viewport and real device scale as the desktop, then call
`capturePresentation({frames:120,warmup:30})`. It records actual context attributes,
GPU renderer, dimensions and raw callback times. Compare headed with headed and
headless with headless; presentation feedback in headless is not display time.
Confirm all negotiated GL attributes match before attributing differences to
canvas topology. Keep the window visible and avoid screenshot tracing categories.

The trace summary includes scheduler samples selected by BeginImplFrame time:
refresh interval, delivery delay, BeginMainFrame send delay, missed-deadline state,
draw offsets and deadline-mode updates. Deadline updates are assigned by time on
the compositor thread, since they carry no sequence. Ack offsets similarly mean
an ack *arriving during* that impl frame, not an identified submission. Send-after-
ack pairs the most recent preceding ack on that thread at most once, including
across impl frames. Small gaps alone do not prove throttling. Presentation reports
still select by termination, so their interval has a latency-sized edge bias.
Use steady-state captures and inspect raw samples before explaining a scheduler
state; `missedLastDeadline` alone does not diagnose CPU over-budget work.

For operation attribution, import `captureWebGLCalls` from `webgl-performance.ts`.
Read `canvasPresentationInfo` before the wrapper, then run:

```ts
await captureWebGLCalls(() => captureBrowserPerformance({
  frames: 120,
  warmup: 30,
  describePresentation: false,
  step,
}));
```

This is diagnostic instrumentation: its timings and dropped-frame counts are
not performance measurements. Normalize counts by measured **plus warmup**
compositions, checking the renderer sample count. Workers and previously copied
GL method references are unobserved. `bufferUploadBytes` honors typed-array
offset/length overloads; `suppliedViewBytes` is only an upper bound and may include
the entire Wasm heap. `clearsByLastViewport` labels command order, not cleared
pixel area or verified framebuffer size. Metadata queries can synchronously drain
the GPU queue, so never include them in per-frame query-cost claims.

Bounding glyph filter inputs removes desktop-sized scratch work from picture
replay. This is separate from group-opacity bounds: it needs no scene extent
walk. Bounds are used only under positive scale plus translation: rotated
filter resampling can need input beyond the local bound, especially in small
previews. Unknown matrices, skew, reflection and perspective stay unbounded.
Tree display-list replay checks this rule too and falls back to direct painting
under a known unsupported matrix; hosts without matrix queries keep unbounded
filters and display-list reuse. Effects warp raster snapshots. Keep the
glyph-specific pixel oracle, stable atlas and clip-origin controls when changing
CanvasKit versions. Display-list reuse still executes native filter commands;
only retained raster reuse avoids that work entirely.

## Architecture and the frame budget

GPUI owns a native primitive scene and its GPU submission path. Yore retains
widget state and local layout, then uses Skia pictures, raster caches and damage
repaint. Both can avoid work for unchanged views; the important distinction is
what reuse preserves. A Yore raster cache reuses pixels, while a picture replays
GPU operations, including filters. The glyph experiment demonstrates why a low
JavaScript paint count alone is not enough to establish cheap composition.

The browser adds CanvasKit's JavaScript/Wasm boundary and Chrome's commit,
compositor and presentation scheduling. Native timing needs its own capture;
headless browser feedback cannot stand in for it. A renderer rewrite is not
justified by that architectural difference alone: bounding an accidental large
layer removed most of the measured queue without replacing Skia or the host.

For a 60 Hz target, 16.67 ms is the entire interval, not a safe CPU-draw budget.
Keep ordinary update plus draw comfortably below it, inspect p95/p99 and long
pauses, and verify actual presentation alongside CPU work. At 120 Hz the interval
is only 8.33 ms. The same workload can therefore be smooth at 60 and miss deadlines
at 120. Arbitrarily large synchronous scene replacement cannot have a universal
60-fps guarantee. Virtualize large collections, bound visible work, move expensive
preparation off the main thread, and keep damage local before adding more caches.

Acceptance should cover real wheel/drag/typing input, overlapping active and
inactive windows, resize, text churn and one animated or worker-driven neighbor.
Use native input-to-presentation events for interaction latency and distinguish
those from the scripted renderer-throughput steps in this laboratory. Preserve
raw outliers and identify their cause; neither a low median nor an idle callback
clock proves a minimum frame rate.

## Cold icon population

Use `scripts/renderer/mask-population.ts` through the pinned agent-browser CLI.
Open a fresh browser session with `?user=Perf&saver=0&welcome=0&renderer=skia`,
set `yore.skia.iconCacheDebug=1` before reloading, and wait for the app registry
and desktop boot to settle. Keep that wait, viewport, DPR and network state the
same in both arms. The capture adds no rAF heartbeat:

```js
const { captureMaskPopulation } = await import('/scripts/renderer/mask-population.ts');
const { agentOpen } = await import('/scripts/e2e/agent-open.ts');
await captureMaskPopulation(() => agentOpen({ app: 'glyphs' }));
```

`firstPainted` and `viewportPainted` are ends of CPU-presented desktop frames
containing successful mask draws, not compositor feedback. The visible cohort
contains requested numeric widget IDs encountered under a non-rejecting paint
clip. It excludes the offscreen hydration buffer; use an unobscured window fully
inside the desktop. Named toolbar icons are excluded. Readiness alone is not a
paint. The capture fails if its bounded observations or renderer ring overflow.

The icon debug dump includes queue slices and source/atlas/restore aggregates.
Queue wait, synchronous job time and asynchronous completion time are separate.
A slice checks its elapsed time before starting the next job, so its maximum can
exceed the budget by one job plus bookkeeping. Do not interpret 2 ms as a hard
preemption deadline. The queue retains the existing last-in-first-out priority
for atlas and restore jobs and a 50 ms timeout fallback when rAF stalls.
On a browser frame clock, rAF schedules a zero-delay task for the slice rather
than running its jobs inside the animation callback. This lets the browser
finish that rendering opportunity before starting more icon preparation;
it does not guarantee that the GPU has presented. The task and stall timeout
race through one guard, so they cannot drain twice. Hosts without rAF retain
their zero-delay task path. The 32-job/2-ms budgets are unchanged.

Each mask owner also retains one tint paint. Repeated draws with the same RGBA
values reuse its color filter; a changed value replaces the filter, and owner
disposal releases the paint. This is bounded to one current tint per owner,
not a map of every color encountered. SkPaint retains the filter and recorded
draws copy the paint, so later tint changes must not recolor existing pictures.
The mask tests compare recorded replay with fresh paints on both atlas and
fallback paths, including mutable color objects and fractional transforms.

Measure initial grid construction separately from mask population. Also retain
frames after population: atlas pages switch from source images to immutable
sprites after a shared 200 ms quiet interval. That switch can invalidate a window
raster. Count those records and their duration rather than hiding them outside
the first-viewport metric. A sustained stream of additions keeps using valid
source images until it goes quiet. Fully clipped masks still prefetch their
sources but do not prepare or sample an atlas variant.

Retained display lists collect the atlas pages actually sampled while recording
and touch those pages in the atlas LRU on replay. Native `drawPicture` does not
call the JavaScript mask draw path, so without this accounting an actively
displayed desktop icon page can look unused and be evicted by scrolling another
window. Fallback source images do not count as sampled atlas pages. The page references
are cleared when the list is released or replaced; they do not pin resources,
increase the 8 MiB atlas budget, suppress generation invalidation, or recreate
an already evicted page. Window raster reuse needs no page touch because it
samples the finished window image rather than the atlas.

Atlas convergence notifications identify the source/width/height/DPR variant,
not only the source URL. Each mask owner remembers variants it actually painted
through the fallback route. A matching snapshot consumes those pending entries
and invalidates the owner once (or each affected mask id without an owner-level
callback). Several sizes of one source can remain pending together. Merely
loading a source, or drawing an already available sprite, does not subscribe to
another owner's size changes. Replacing/deleting an id and disposing an owner
clear its pending entries. Drawing a sprite before the quiet callback does not
erase earlier fallback dependencies: another part of a retained raster may
still hold those pixels. The existing variant-generation checks remain intact.

Run timings without tracing; use a separate trace to verify the actual frame
interval and scheduling. For settled pixel comparisons, warm the actual icon-grid
scroller in the baseline (not its sidebar). Compare repeated baseline captures
as well: atlas packing can introduce tiny edge quantization differences even
without a code change. Retain the raw screenshots and report those differences.

Clipped masks also stop touching their source image in the picture LRU. Under
memory pressure they can be evicted before visible masks; scrolling back queues
restoration. This matches subtree viewport culling, and should be included when
checking low-memory scrolling.

### Glyphs startup and layout preload

Use a fresh worktree-scoped browser session per run and alternate the two
servers. The driver uses only the pinned agent-browser CLI and closes its
session even on failure:

```sh
python3 scripts/renderer/capture-glyphs-startup.py --port 8387 \
  --session pc-worktree-startup-after-1 --expect-threads 1 \
  --output /tmp/skia-startup-after-1.json
```

Use `--expect-threads 0` for a baseline without preload. The assertion runs
before opening Glyphs, so a silently missing preload cannot masquerade as a
warm arm. Output includes boot CPU frames, measured callback intervals,
per-window layout counters, mask population, GPU metadata and host load.
The companion PNG and console file preserve the whole window and worker
initialization/reuse evidence. The five-second boot settle keeps preload
outside the open interval. Fresh sessions do not flush network/OS caches.

For preload's own main-thread cost, launch a separate diagnostic session
with `--init-script scripts/renderer/layout-preload-diagnostics.js` and read
`yoreLayoutPreloadDiagnostics` after boot. It times idle callbacks and worker
`init` posts carrying fonts, records distinct backing-buffer bytes and
captures long tasks. It is bounded, installed only in that disposable
session, and must not be used for scoring frame pacing.

Preload starts only in the browser Skia host, after presentation and when
idle; a busy page or a browser without idle callbacks retains on-demand
startup. An unused worker persists until host teardown, so there is a memory
cost even if no large app is opened. Chrome attributed 7.2 MiB of JavaScript
memory to the idle worker in the measured configuration; the same page's
total fell by 7.9 MiB after ending it. This is browser API accounting, not
total OS residency. Once used, the worker follows the ordinary 30-second
idle reaper. Layout mode `off` disables preload too. Results and limitations
are recorded in [the measurements](skia-performance-results.md#layout-worker-preload--2026-11-01).

### Pending bulk layout

A cached window can keep its complete previous raster while its layout worker
answers a bulk update. The hold follows outstanding work for the latest inputs,
not a frame count. It ends when layout becomes current, two replies arrive
without catching up, or one second elapses. The one-second cap is a safety
policy with margin above the measured 684 ms cold round trip, not a target
latency. Completed replies are counted independently of resettable debug stats;
an accepted reply can still answer an older scene.

Failure, expiry, exact geometry reads and windows that cannot hold still use
the synchronous fallback. Video and canvas surfaces bypass the hold so a cached
raster cannot park their producers. A held static window can show old pixels
for up to one second; removed nodes are no longer interactive and new nodes
await layout. This preserves the existing input policy and does not promise
immediate typing or hover feedback during a bulk update. The cap is checked
when painting; it does not add a heartbeat to idle windows. A worker that never
answers and never reports failure falls back on the next presentation after
the cap. Continuous scene changes can still reach the expensive synchronous
fallback. Font invalidation can also clear the pending request and take that
fallback on the next paint.

Enable `yore.skia.damageDebug` for expiry reason, elapsed time, completed replies,
pending duration, reasons a window cannot hold, and synchronous settle duration.
The deterministic regression driver is:

```sh
python3 scripts/renderer/capture-glyphs-startup.py --bulk-hold --port 8387 \
  --session pc-worktree-hold-after --expect-threads 1 \
  --output /tmp/skia-hold-after.json
```

Copy the same `bulk-layout-hold.js` and startup driver into the baseline checkout
before comparison. Protocol `controlled-bulk-hold-v2-realize-all` explicitly
selects automatic layout threads and realizes all TileGrid tiles, because the
normal virtualized Glyphs scene is below the 1,500-node escalation threshold.
The capture records the threshold, node count at the delayed post, final node
count and realization policy, and rejects a run without a large threaded scene.
This larger post-virtualization control is not comparable to v1 startup timings.
The driver waits for Glyphs' empty cached window before releasing the manifest,
delays its first layout post by 300 ms, and invalidates on every animation frame.
It records paints, layout counters and long tasks, validates that the delayed
path ran and eventually became current, and restores all wrappers. This is a
controlled correctness reproduction, **not** a cold-open speed or idle-power
benchmark. Physical display cadence and GPU metadata accompany the capture.

## Passive input captures

`browser-interaction.ts` exports `beginInteractionCapture(label)`,
`markInteractionPhase(label)`, `finishInteractionCapture()` and
`cancelInteractionCapture()`. Import by the stable module path, after desktop
boot. The capture subscribes to enabled profiler recordings, keeps at most
5,000 samples, and rejects overflow or non-increasing timestamps at finish.
It creates no timer or rAF heartbeat, so a quiet desktop contributes no renderer
frames. It restores the previous profiler enabled state on finish/cancel; do
not change that state through another consumer during a capture. Heartbeat and
passive captures exclude each other. Per-phase statistics select samples by
start time and retain their full duration, including work crossing a boundary.

Presentation metadata is queried before the start mark. Capture records page
arrival times and key/code for keydowns, visibility changes, long tasks and
actual desktop draws. Chrome's `EventLatency` uses the trace clock separately:
never subtract a driver timestamp from it. Its type and child stages are
observed from the trace, not assumed from a Chromium version. Events carrying
a display id contribute to `presentationLatencyMs`; all completed events also
contribute to `terminationLatencyMs`. Key-release termination is not display
feedback. Missing EventLatency yields null plus a reason, never zero latency.
`idleIntervals` counts unique no-update reporters outside display-frame stats.
Incomplete reporter/event/stage pairing needs inspection before using a run.
Each input type also carries `presentationFeedback`: gaps between the unique
display feedback its events were presented in, excluding resource-only display
updates (a display id with conflicting endpoints yields null gaps). Pass
`--input-timeline` to `browser-trace-summary.ts` for each selected event's
absolute trace-clock endpoints and stage spans, in order; the ids in it are
recyclable, so never deduplicate or join on them.

Use **`agent-browser trace start/stop`**, not `profiler --categories`, for joins.
The pinned 0.38.2 profiler exporter was observed to round 64-bit ids,
collapsing hundreds of reports into a few display ids. The parser preserves signed and unsigned decimal identities, including the
missing-surface sentinel `-1`. It rejects suspicious populations of aligned
large ids (at least eight large occurrences, three distinct tested ids, all
on the float64 integer lattice for their magnitude, with spacing at least 64). Negative ids alone are valid: the final standard trace contained
hundreds of exact signed identities. This is a corruption tripwire,
not proof that every accepted file is lossless. Multiple main updates sharing
a display can be legitimate; `sharedDisplayMainUpdates` counts the extra
updates rather than rejecting them. Keep raw Chrome trace bytes.

A repeatable slow-typing Glyphs diagnostic is:

```sh
python3 scripts/renderer/capture-glyphs-interaction.py \
  --port 8387 --session pc-WORKTREE-glyphs-filter \
  --output /tmp/glyphs-filter
bun scripts/renderer/browser-trace-summary.ts /tmp/glyphs-filter-trace.json /tmp/glyphs-filter.json
```

It uses a fresh headed Metal session at DPR 2 and records the actual display
interval in the trace. No 60 Hz result is implied. Each `press` waits for the
CLI acknowledgement; the target spacing is 125 ms but command overhead can
make it longer. Read the recorded input timestamps. This intentionally lets
the app's 120 ms debounce fire between keys, stressing repeated rebuilds;
it is not a fast-typing/coalesced-filter scenario. `keyboard type` did not emit
per-character keydowns in the pinned CLI; `press` does. The driver validates
the five letters, select-all and Backspace by key, and records code as well.

Add `--attribution` for damage/layout logging and longer caller stacks. These
runs explain branches, not performance scores. Screenshots are taken only after
finish/trace stop; readback must not perturb the marked interval. Filtered
screenshots come from a second unmeasured filter operation. The structural
probe records scene-size-changing apply start/end; the next presented frame
with a `recorded`, `damaged` or `direct` outcome for that root gives a CPU paint
boundary. This is not the app search-signal commit, nor proof that every new
icon was displayed. The search field's key feedback and the later debounced
grid rebuild must be reported separately. Faster typing and wheel during
population remain separate scenarios.

`TileGrid` is the selection-free public layout for fixed-size, windowed tiles.
It shares `TileWindow` with IconGrid and the collection row-window math. A
program supplies unique `keys` and fills `onTileNeeded`'s tile; state belongs in
the model because offscreen content is disposed. `revealIndex` realizes a model
position before scrolling. `overscan` is pixels, converted to whole rows.
Visible rows request content first. `IconGrid` retains its existing geometry,
measured rows, focus, selection, marquee and held drag sources.

For Glyphs, fixed 32 px tiles, gap 4, inset 8 and overscan 200 preserve the old
auto-fill layout. The spacer's resize gives client width excluding the gutter;
tile height is a contract, not an estimate. Very large windows can still cross
the threaded-layout threshold because their visible content itself is large.

The startup diagnostic accepts `--realize-all` as an intentionally overloaded
TileGrid control, separating node count from the new placement structure. Do
not mix that control into ordinary startup summaries. Window effect completion
requests a final live frame: its last animated frame may still contain a
snapshot taken before resources loaded.

The filter diagnostic now accepts `--cadence-ms 70` for coalesced typing. The
CLI's per-command overhead prevented that cadence, so `dispatch-input.mjs`
uses acknowledged CDP key events in the existing agent-browser session.
`capture-glyphs-wheel.py --port PORT --session SESSION --output /tmp/glyphs-wheel`
connects its wheel driver before opening and captures forward/return scrolling.
Raw CDP handles only these demonstrated input gaps; navigation, inspection,
trace export and screenshots still use the pinned agent-browser CLI. Compare
recorded input timestamps with mask readiness before calling a wheel run
"during population". No tests or profiler runs should overlap scoring.

The wheel driver defaults to headed. `--headless` selects offscreen presentation
and records `windowMode` in the artifact; read the actual scheduler interval from
the trace. A 16.666 ms headless interval is not a physical 60 Hz display result.

The shared driver is now `capture-window-wheel.py`; `capture-glyphs-wheel.py`
remains a compatibility entry point with Glyphs as the default workload. For
settled Sheet scrolling, use:

```sh
python3 scripts/renderer/capture-window-wheel.py \
  --port 8387 --session pc-WORKTREE-sheet --output /tmp/sheet-wheel \
  --workload sheet --settled --delta 60
bun scripts/renderer/browser-trace-summary.ts /tmp/sheet-wheel-trace.json /tmp/sheet-wheel.json
```

This creates a normal 100-row, 10-column document through the file service,
opens it in Sheet, and waits two seconds before capture. It sends 20 real wheel
ticks in each direction, 60 CSS px per tick at a 50 ms target cadence, into the
default window's grid. No input changes cells. `--settled` excludes opening from
the marked interval; without it, the existing open-and-wheel protocol remains.
The default delta remains 120 for Glyphs. Sheet's default grid has 100 rows, so
20×120 reaches its end-stop: do not count those clamped ticks as scrolling.

The driver records actual window-scroller offsets and `scrollValidation`.
Settled runs fail unless the same scroller travels the full requested distance
in both phases; coalesced changes are allowed. A cold-open run only requires
movement in both directions because its first inputs may arrive before the
window becomes interactive. Retain failed artifacts for diagnosis, exclude them
from scores, and inspect the final screenshot to confirm the content returned.

For sustained input, keep the same distance with
`--delta 10 --ticks 120 --cadence-ms 16.667 --in-flight 2`. A single outstanding
CDP wheel command was observed to wait about two headless display intervals for
its acknowledgement, limiting actual delivery to 30 Hz despite a 60 Hz target.
The optional pipeline permits at most two outstanding commands and waits for
all acknowledgements before finishing a phase. Its default is still one, so
existing slow-input protocols are unchanged. Always report the page's delivered
event count and cadence, not just the requested rate. Protocol and requested
tick count, delta, cadence and pipeline limit are saved in the artifact.
The trace summary's per-phase `inputDelivery` reports count, average rate over
the first-to-last event span, and gap percentiles for each event type. It excludes
the deliberate gaps between phases from cadence calculations.

To separate first-traversal work from revisiting rows, add `--warm-travel` with
`--settled`. Before the capture marks, the driver sends the same forward/return
gesture and waits 1.2 seconds after each direction. It independently validates
the warm-up's actual travel, saved as `warmTravel`; the scored gesture must still
pass its own `scrollValidation`. This warms resources and execution paths, so it
is not a resource-only intervention. Pair fresh sessions with and without it,
alternate their order, and report the delivered cadence in both arms.

`maskSamples` records existing shared mask counters at capture start, the turn,
and capture end, plus pending atlas/restore counts. Compare counter deltas:
`sourceReads` identifies new source requests, `vectorBuilds` new vector images,
and `drawHits - atlasHits` fallback draws. The counters cover the shared cache,
not exclusively the target window. A sample is absent if no application window
has been observed yet (for example, at the start of an open-and-wheel run).
No cache-debug logging or queue profiling is enabled by this sampling.

The trace summary's optional second argument is the matching passive interaction
capture, either a direct export or the driver's `{ result: ... }` wrapper. Version
5 maps each phase through the shared start mark and rejects duration differences
over 0.1 ms or unordered/out-of-range phases. Supply the matching files: duration
agreement is a sanity check, not proof of artifact identity. The trace is sorted
once for the whole capture and every phase.

Phase renderer frames, input observations and long tasks are selected by start
time; durations are not clipped. Trace presentation/input reporters are selected
by termination time, so an input crossing a phase boundary belongs to the later
trace phase. Do not equate these populations. Each phase also separates desktop
frames containing a `recorded`/`direct` window paint from the other frames; these
are whole desktop composition timings, not isolated window costs. Display-list
work can occur in either group.

For input attribution, use `presentationStagesMs`, which includes only events
with a display id, matching `presentationLatencyMs`. `stagesMs` retains all
terminated input events, including coalesced events that may spend almost no
time on the main thread. A median across those events cannot explain the main
processing time of presented inputs. Stage medians must not be summed to infer
an end-to-end median.

The mask queue also budgets synchronous request startup (`read` in its kind
statistics). Network completion is separate from synchronous slice time. A warm
entry is still immediate. `capture-glyphs-startup.py --immediate-reads` is a
same-build diagnostic control that bypasses only those read-start jobs after
boot; use isolated revisions for final scoring.

For CPU attribution, add `--profile` to that driver. It writes a
`.profile.trace.json` and labels its timings as attribution-only. Summarize a
specific task, in milliseconds after the capture-start mark, with:

```sh
bun scripts/renderer/profile-summary.ts /tmp/open.profile.trace.json 83.64 163.27
```

The extractor joins ProfileChunk by process/profile identity, not thread: Chrome
emits chunks on sampler threads different from the profiled thread. It rebuilds
absolute sample times, sorts negative-delta corrections, and clips intervals to
the requested task. It labels the capture thread and other worker profiles
separately. Sampled inclusive rows overlap and are not elapsed stage timings.
The pinned profiler exporter remains unsuitable for compositor/display-id joins;
use the standard trace exporter for presentation scoring.

`capture-window-wheel.py --layout-probe` separately attributes synchronous
layout to scroll commands. Its bounded `layoutWork` stream records scroll
commands, tree flushes and actual `SceneLayout.flush` calls, including scene
revisions, visited/restyled nodes and convergence passes. Slice it by the
capture's phase timestamps and root id; installation also observes startup.
Scroll commands can nest during offset reconciliation: `parentScroll` and
`scroll` identify that nesting. Durations are inclusive, so do not add a parent
scroll's time to its children or a tree flush to its engine calls. The probe
observes main-thread synchronous layout, not worker execution. It restores the
wrappers on finish and fails the capture if its 20,000-entry limit is exceeded.
These captures are labelled attribution-only and must not be used as scores.

`capture-window-wheel.py --paint-probe` times `SkiaTree.prepare` (where a root
records or repaints its picture; the blit is not timed) separately for each root. Its `paintWork` entries contain the start, duration, root id,
root kind, element id and scene node count. It also records scene/layout/resource
revisions and changes to the atlas variants sampled during a non-window root's
last observed paint. `paintInvalidations` attributes invalidations occurring
inside atlas-ready notifications. A changed-variant count can persist across
replays until the next observed recording; join it to the frame's per-root
picture outcome rather than counting every nonzero sample as a re-record.
Window rasters own a nested variant collector, so this outer observer does not
report their dependency set. These timings include replay and cache maintenance as
well as direct painting. Slice by phase before grouping by root; startup is
also observed. The wrappers are restored on finish, and exceeding 20,000 entries
fails the capture. Like the layout probe, it marks the capture as attribution
only and must stay off during scoring.

`--scroll-raster-timings` adds optional setup, extent calculation, state capture,
eligibility, raster and finish spans to the experimental scroll probe's own
frame entries. Its instance override bypasses the prototype paint probe, so use
both to attribute the experimental window and other desktop roots. These are
main-thread wall spans, including native waits, not GPU execution timings.
When pixel verification is enabled its readback is inside the raster span.
The flag marks the capture attribution-only and must stay off during scoring.

`capture-window-wheel.py --settled --scroll-raster-probe full|copy` is an
experimental raster control for the fixed wheel fixture, not a production
rendering mode. Both arms own an offscreen window image. `full` repaints it;
`copy` moves unchanged, integer-pixel viewport contents and paints the exposed
strip and scrollbar. Scene, resource, focus, palette, geometry or non-scroll
invalidation changes fall back to a full paint. `scrollRaster` reports fallback
reasons, changed input fields and up to 5,000 paint timestamps for joining to
the enclosing renderer frame. Overflow fails the capture.

Add `--verify-scroll-raster` to the copy arm to compare every copied image with
a fresh full render on the same GPU. Failed readbacks throw immediately. A
completed capture with no copied frames or any differing pixel fails after
its artifacts are saved. Verification
is attribution-only: allocation and pixel readback make its timings unsuitable
for scoring. The screenshot is taken while the probe still owns the image;
only then are its instance hooks restored and resources released. Tests cover
both scroll directions, changed content, fractional fallback, hook cleanup and
full-control parity with normal window opacity. This fixture does **not** prove
copy eligibility for translucent backgrounds, overlapping siblings, live
surfaces, transformed or rounded clips, or a shared raster memory budget.
The probe rejects known stationary-pixel hazards before copying: nonuniform
ancestor fills, rounded or partial ancestor clips, group effects, unbounded
paint and live surfaces. Bounded stationary sibling subtrees are repaired at
both their original intersection and where the copy carries their old pixels.
The exposed strip joins these repairs, snapped outward to the backing's pixel
grid. Rectangles merge only without increasing their union area, preserving
thin L-shaped edge regions. More than eight regions or a summed repaint area
over half the viewport falls back to full paint; these are cost limits, not
pixel tolerances. A stationary node's changed state still forces a full paint.
`repairedCopies` counts accepted copies needing stationary repairs;
`repaintRects`/`repaintArea` count actual in-viewport partial work, including
the exposed strip and work subsequently superseded by an atlas fallback,
excluding the separately repainted scrollbar. `hazards`
counts decisions; `hazardDetails` saves the first 32 distinct reason/node
geometries. These are conservative checks, not a complete production contract.
The initial guard rejected Glyphs at the toolbar's 2 px paint fringe; repairing
stationary intersections makes it eligible again. Earlier copying scores are
historical measurements of the unguarded fixture, not this repair implementation.
Use the strict policy without verification to diagnose wholly rejected scenes;
sampled copy scoring fails explicitly when no copy ran, after saving artifacts,
rather than waiting for a verified reuse that cannot happen.
Use an ordinary-renderer arm as well as `full`; the experiment's full repaint
and global revision checks have their own cost and alter atlas usage.

`--scroll-copy-policy offscreen` narrows only the experimental scene/mask
guards. It snapshots node state, layout, mask identity and retained-child order
in content coordinates, rejecting changes that touch the copied overlap or
stationary chrome. Added, removed or invalidated nodes entirely outside that
overlap may be ignored. Global invalidation, atlas revisions and the other
resource/geometry guards still force a full paint. Unsupported embedded text
geometry or more than 5,000 nodes rejects the comparison. The `full` control
also performs this comparison so its bookkeeping cost remains measurable.
`regionChecks`, `ignoredChanges` and `regionRejections` expose the decisions.

The probe alternates two surfaces: ordinary image draws read the previous
surface while clears and strip paints write the other. This avoids the first
copy's new shader-link waits observed with the same-surface source-blend
experiment; it does not promise that future shader compilation cannot stall.
`rasterBytes` accounts for both RGBA surfaces, excluding extra backend storage.
These allocations remain outside the production raster budget. Keep GPU pixel
verification separate from timing, and retain first-use stalls in the scores.

`--scroll-copy-policy sampled` adds dependency tracking and unchanged-frame
reuse to the offscreen policy. Full paints collect atlas variants; partial
copies retain the old dependencies and add those drawn in the exposed region.
A changed sampled version forces a full paint, including a version that changes
during the partial paint. Unrelated global atlas revisions can pass. The union
is conservative: it may retain entries whose pixels have scrolled away until
the next full paint, but it cannot forget dependencies of untouched pixels.
With zero displacement and unchanged content, it composites the existing image
without painting, taking another snapshot, or swapping surfaces. Global
invalidation and all other region/resource guards still apply.

`reused`, `sampledVariants`, `verifiedCopies` and `verifiedReuses` supplement the
existing counters. Per-paint timestamps distinguish `copied` and `reused`.
Verification in this policy requires both paths to execute and compares every
copy and reuse against a full GPU render. The other policies retain their
earlier eligibility behavior for direct comparisons.
After a sampled-policy timing capture and its trace have ended, the driver
requests one verified reuse without invalidating the cached pixels. It saves
`finalRasterVerification` separately from the scored counters and fails if the
retained image differs or the check paints a replacement instead of reusing it.
This catches stale final pixels in the actual timed run without inserting a
readback into its measurement interval.

`--atlas-budget-mib N` overrides the atlas budget in that fresh browser session
only (8–64 MiB). It runs before opening the workload and does not persist a
setting or change the production default. Use an explicit `8` control against
a larger value to distinguish atlas eviction from source-cache misses.
`maskSamples` includes the limit, accounted bytes, page count and sprite counts
by size at start, turn and finish. These bytes conservatively count surface plus
snapshot storage; they are not an OS memory measurement. The top-level
`atlasBudgetMiB` field labels an override, including when combined with the
scroll-raster experiment. A higher limit alone is not an accepted optimization.

For repeatable standalone topology controls, run
`capture-presentation-control.py --port PORT --session SESSION --mode gl-copy --output /tmp/copy`
and the corresponding `gl-direct` arm in fresh sessions, alternating order.
The driver records actual context attributes, dimensions, renderer and host load;
it exports a standard trace and takes its screenshot after the capture.

Add `--wheel` for a passive real-input control: 120 ticks of 10 CSS px in each
direction, target spacing 16.667 ms, at most two CDP commands outstanding. Add
`--headless` for the offscreen schedule; the default remains headed. There is no
animation heartbeat in this mode: each wheel event updates the offset and asks
for one rAF if none is pending. The driver checks all 240 delivered deltas and
that the last draw in each phase used offsets 1,200 and 0 respectively. Draws
can coalesce multiple inputs. This measures input-driven canvas updates, not
native compositor scrolling. The 2D and GL fixtures have different simple
artwork; only the two GL modes share the same shader and negotiated attributes.

The result uses `canvas-wheel-control-v1` and includes `controlDraws` separately
from the empty Skia `rendererFrames`. Pass its JSON as the second argument to
`browser-trace-summary.ts` to obtain the same phase clock mapping, delivered
input cadence and presented EventLatency stages as the desktop captures.
Metadata queries and warm paint precede the start mark. Screenshots follow the
end mark. Read the trace's measured interval; headless results are not physical
display latency. Do not subtract independent stage medians or treat an earlier
desktop capture and a later control as a matched A/B.

For a controlled work sweep, `--wheel --work-ms 8` occupies the main thread
for a target 8 ms at the start of each requested rAF, before drawing.
`--input-work-ms 4` instead adds work inside each wheel handler before it
schedules the draw; the two options can be combined. Each accepts 0–20 ms and
requires wheel mode when nonzero. These are explicit diagnostic busy loops,
not a simulation of Skia's algorithms, GPU passes, resource jobs or allocation.
They measure elapsed main-thread occupancy, including any OS preemption.

Input timestamps are captured before the handler work. Each input and draw
records its actual `workDuration`; phase summaries expose `controlInputWork`
and `controlDraw.syntheticWork` separately from the complete draw duration.
Always check actual duration, delivered cadence, coalescing, travel and trace
stages before attributing a latency change to the requested work budget.

Phase summaries also include `activeInput` when at least two inputs arrive.
It selects CPU draw starts and unique display-frame reporter terminations
between the first and last input timestamps, excluding the settle wait.
`displayFrameRateHz` is a rate within that observed interval, not a guarantee
that every event produced a distinct frame. The interval has presentation-
latency edge bias, and CPU draw gaps are not presentation gaps. Report these
alongside delivered input rate, coalescing and dropped intervals: zero dropped
reporters can coexist with only about 50 displayed updates per second.

`displayFeedback` reports gaps between unique presented-display reporter
termination timestamps, both for whole phases and inside `activeInput`.
It deduplicates main/impl reporters and multiple surfaces sharing a display id.
Distinct ids with the same timestamp count as `coincidentDisplayIds`, producing
one timestamp rather than zero-length gaps. If any selected id has conflicting
timestamps (including a member outside the selected interval), `gapsMs` is null
and `conflictingDisplayIds` names the invalid population. Empty and single-time
populations also have no gap statistic. No tolerance or refresh-grid snapping
is applied: distinct timestamps 1 µs apart remain distinct. These are browser
feedback gaps, not measured panel scanout or proof of distinct scroll positions.

`capture-glyphs-wheel.py --presentation-probe copy|direct` repeats the same real
input workload with two matched viewport resizes before scoring. The direct
probe attaches the existing GL backing below the transparent input canvas and
omits its output clear and copy. Version 2 asserts two replacement backings and
matched nonzero counts of omitted clears/copies. **Desktop capture is deliberately unsupported in this probe:**
the production capture source still refers to the now-empty input canvas.
Compositor screenshots remain valid. The hook is page-local; close/reload the
session to remove it. Never use it as a production setting or a correctness
claim for capture, context recovery or software fallback.

The lifecycle-complete direct-layer candidate is preserved locally on
`perf/skia-direct-layer-experiment` at `af0d3a1a8` (baseline `9f9b2f465`). It
passed capture, resize, context recovery, software fallback and input checks,
but is not the default: three Sheet pairs repeat a feedback-gap p95 increase
from 16.7 to 25 ms. See the results document for all six workload pairs and
the distinction between browser feedback and physical scanout.

To reproduce its correctness checks, create an isolated checkout of that
commit, serve it with `dev-server.py`, and run the candidate's
`scripts/renderer/check-presentation-layer.py --port PORT --session SESSION
--output /tmp/presentation-check`. This headed Metal/DPR-2 driver performs
readbacks and deliberate context failures; never run it during scoring.
Its `verify-presentation-layer.ts` compares captured pixels, bitmaps and encoded
PNGs against the visible backing at three scales. Candidate diagnostics label
the topology `layer`; its legacy presentation probe rejects that topology
instead of silently labelling an already-direct desktop as the copy arm.


`capture-glyphs-wheel.py --attribution` enables damage-decision logging and
stores up to 5,000 structured decisions in the capture. Overflow fails the run.
The renderer logs changed cache inputs, atlas changes, record decisions, and
why scene damage fell back to a full repaint (change count, missing snapshot,
or an extent that exceeds the damage budget). These logs add overhead: use a
separate normal capture for scores.

`capture-glyphs-wheel.py --profile` instead records a CPU profile trace; it does
not start the standard presentation trace alongside it. Use `profile-summary.ts`
with offsets from the capture start to attribute a phase. The output is labelled
`profiled`, and its trace has the suffix `-profile.trace.json`; its rounded
profiler-export identities must not be used for presentation or input joins.
