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
It records CPU observation, composition, optional frame-end patch repaint,
and submission, plus recorded/reused/damaged/direct/allocation-failed picture
counts. Each root also has a window/display-list kind and per-outcome counters;
held windows are explicit and repeated regional draws remain separate counts.
Observation includes pre-composition bookkeeping such as text frame setup.
Skipped and throwing frames have separate outcomes. The total also
includes bookkeeping and worker-frame delivery outside the named phases.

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
