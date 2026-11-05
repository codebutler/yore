# Skia output damage: instruments and baseline (2026-11-03)

Baseline for the output-damage work, measured on the tree before any rendering
change (HEAD `3e34cd5bb` plus the instruments in this commit). Every number is
CPU submission time or a frame interval; none is GPU cost unless the table says
so. Re-run the same scripts after each task and compare.

## Instruments added

- `SkiaFrameSample.damage?: { rects, fraction, bufferAge }`, set by
  `noteSkiaDamage(rects, fraction, bufferAge)` (a no-op outside a frame). Nothing
  calls it yet: later tasks do.
- `SkiaFrameSample.interval?`: this scheduler callback's timestamp minus the
  previous callback's. Absent on the first frame and for `drawNow`. Measured in
  `drawFrame` (`skia-desktop-environment.ts`) whether or not profiling is on, so
  the first sample after `start()` has one.
- Native `poll()` status gains `gpuLatencyMs` (`metal.mm`, `ffi.ts`): commit to
  `GPUEndTime` of the last completed present command buffer. It includes the
  queued Skia work and present pacing, so it is a latency, not a cost. A
  `gpuMs` (`GPUEndTime - GPUStartTime`) was tried and removed: Skia submits its
  own command buffers ahead of the present buffer, and Ganesh has no GPU
  elapsed-time stats on Metal, so it always read 0. Skia's GPU cost is not
  observable natively without Metal counter sampling or Instruments.
  (Superseded: Skia's own command buffers are timed now; see "GPU time".)
- **Native comparison** uses CPU compose time and frame interval (native is
  CPU-bound) plus `gpuLatencyMs` for pacing. The native comparison targets are
  the "Full" and "Filer only" rows below; there is no native no-Mail run.
- **Browser comparison:** the no-Mail tables are the informative ones for hover
  and idle. With Mail open the desktop redraws every frame whatever the load, so
  the full-set tables only show the cost of a full recomposite.

## Method

Same app set, same three loads, every run.

- Set: Wrench (its New-or-Open dialog is dismissed with Open, which starts the
  default Blank Project), Text, Calc, Clock, Glyphs, Help, Settings
  (`settings-display`), Tasks, Mail, then Filer last (front window), opened with
  `agentOpen` / `openApp`.
- Loads, 5 s each: hover (a sinusoidal sweep over Filer's Places tree, 60 Hz),
  idle (pointer parked in a corner), drag (grab Filer's titlebar, sweep it
  around, 60 Hz). Frames recorded are the frames the desktop drew; an idle
  desktop draws few, so "frames" is part of the result.
- Browser: `scripts/perf/skia-output-damage-baseline.mjs` over raw CDP (agent-browser's
  own mouse cannot drag on the Skia canvas). `?renderer=skia`, 1440x900, a fresh
  agent-browser profile per run (window state persists across reloads, so reusing
  a profile changes the app set), Vite dev server.
- Native: `scripts/perf/skia-output-damage-native-baseline.ts` boots the real
  native desktop in a real SDL window and injects the pointer through the desktop
  remote-input seam. `gpuLatencyMs` is tapped from the desktop's own `poll()`.
- Interval is the scheduler callback interval. The browser's is a `rAF`
  timestamp, so it is quantized to 16.67 ms; the native one is not.
- Compose and present are CPU time of those phases (`phases.compose`,
  `phases.present`): `present` is the submit/`drawImage` step, so it says nothing
  about GPU or compositor time. Total is the whole frame sample.

## Environments

| Run | Renderer | dpr | Cores | Surface |
| --- | --- | --- | --- | --- |
| Browser GPU | ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro), HeadlessChrome 156, no extra flags | 1 | 10 | 1440x900 CSS |
| Browser SwiftShader | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), `--use-angle=swiftshader --enable-unsafe-swiftshader` | 1 | 10 | 1440x900 CSS |
| Native Metal | Apple M1 Pro (Metal), Skia Ganesh, SDL3 window | 2 | 10 | 1024x720 logical, 2048x1440 px |

All on one MacBook Pro (M1 Pro) that was also running other agents' work, so
treat sub-millisecond differences as noise.

## Browser, full set (Mail open)

Mail keeps the desktop redrawing on every frame (see Findings), so frame counts
do not depend on the load. Intervals are ms, p50 / p95.

| Run | Load | Frames | Interval | Compose | Present | Total |
| --- | --- | ---: | --- | --- | --- | --- |
| GPU | hover | 349 | 16.67 / 16.67 | 2.43 / 3.18 | 0.09 / 0.11 | 3.57 / 4.35 |
| GPU | idle | 349 | 16.67 / 16.67 | 2.41 / 2.68 | 0.12 / 0.14 | 3.57 / 4.15 |
| GPU | drag | 349 | 16.67 / 16.67 | 3.41 / 3.69 | 0.09 / 0.11 | 4.75 / 5.14 |
| SwiftShader | hover | 148 | 33.33 / 66.67 | 2.51 / 3.37 | 0.09 / 0.25 | 3.72 / 5.08 |
| SwiftShader | idle | 165 | 33.33 / 50.00 | 2.34 / 2.99 | 0.11 / 0.14 | 3.49 / 4.04 |
| SwiftShader | drag | 137 | 33.33 / 66.67 | 3.48 / 4.46 | 0.09 / 0.22 | 4.83 / 5.88 |

CPU cost per frame is the same on both (about 3.5 ms total); SwiftShader only
shows as a 30 fps cap and a wider p95. The GPU is the floor to beat.

## Browser, without Mail (the desktop can go idle)

| Run | Load | Frames | Interval | Compose | Present | Total |
| --- | --- | ---: | --- | --- | --- | --- |
| GPU | hover | 72 | 33.33 / 233.32 | 2.36 / 4.19 | 0.11 / 0.37 | 3.81 / 6.40 |
| GPU | idle | 16 | 383.32 / 616.64 | 3.31 / 8.68 | 0.24 / 0.47 | 5.99 / 11.29 |
| GPU | drag | 286 | 16.67 / 33.33 | 2.50 / 3.62 | 0.09 / 0.16 | 3.81 / 5.25 |
| SwiftShader | hover | 80 | 50.00 / 216.66 | 2.00 / 3.21 | 0.09 / 0.31 | 3.19 / 4.59 |
| SwiftShader | idle | 14 | 199.99 / 816.63 | 2.93 / 4.34 | 0.14 / 0.32 | 4.28 / 6.34 |
| SwiftShader | drag | 122 | 33.33 / 149.99 | 2.58 / 4.00 | 0.09 / 0.24 | 3.91 / 5.74 |

Hover draws a frame only when the hovered row changes. Idle draws the clock and
a few settling frames.

## Native Metal

Full set (the Mail window exists in this run; `--skip mail` still left
`appWindows("mail") = 1`, so a native "no Mail" run was not achieved), then
Filer alone.

| Set | Load | Frames | Interval | Compose | Present | Total | gpuLatencyMs |
| --- | --- | ---: | --- | --- | --- | --- | --- |
| Full | hover | 258 | 22.13 / 27.95 | 14.39 / 16.44 | 0.04 / 0.05 | 19.85 / 21.99 | 15.72 / 16.08 |
| Full | idle | 263 | 21.61 / 26.13 | 14.23 / 15.97 | 0.03 / 0.05 | 19.68 / 21.27 | 15.68 / 16.13 |
| Full | drag | 257 | 22.17 / 26.39 | 14.47 / 15.86 | 0.03 / 0.05 | 19.99 / 21.50 | 15.70 / 16.04 |
| Filer only | hover | 70 | 18.50 / 254.10 | 2.52 / 5.49 | 0.02 / 0.04 | 5.73 / 9.16 | 6.74 / 14.26 |
| Filer only | idle | 33 | 8.43 / 1003.53 | 1.96 / 9.70 | 0.02 / 0.06 | 8.11 / 13.68 | 6.11 / 13.02 |
| Filer only | drag | 303 | 16.05 / 20.22 | 2.96 / 3.44 | 0.02 / 0.03 | 4.88 / 5.54 | 9.30 / 12.77 |

## Findings

- **With the full set the desktop redraws every frame whatever the load.**
  Mail alone does it: adding the other nine apps one at a time left Filer's
  idle at 2-6 frames per 1.5 s, and opening Mail took it to 90. Every frame is a
  full recomposite with 13 roots (9 windows reuse their cached rasters; one
  display-list root is `direct`). This is the cost output damage has to remove,
  and the reason both browser tables are kept. Why Mail animates was not
  investigated.
- **Native compose is CPU-bound with many windows.** 14 ms of compose for the
  full set against 3 ms for Filer alone. Native is at about 46 fps, below
  vsync, with the CPU as the limit; the browser frame costs 2.5-3.5 ms in total.
- **Native drag with one window already runs at 60 Hz** (16 ms interval), so the
  headroom to win there is CPU, not pacing.
- `gpuLatencyMs` is a pacing signal only (about 15.7 ms with the full set, 6-9 ms
  Filer-only); use it to spot present stalls, not to cost Skia's work.

## Reproduce

```sh
# Browser (start a dev server first: bun run dev -- --port 5391 --strictPort)
bunx agent-browser --session S --args "--no-sandbox" open about:blank   # add the SwiftShader flags for that run
bunx agent-browser --session S set viewport 1440 900
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$(bunx agent-browser --session S get cdp-url)" \
  --url "http://127.0.0.1:5391/?user=Eric&saver=0&welcome=0&renderer=skia" --label gpu-full --out run.json
# add --skip mail for the no-Mail rows; use a fresh agent-browser session for each run

# Native (build the FFI first: bun scripts/native/build-skia-ffi.mjs ...; opens a real window)
bun scripts/perf/skia-output-damage-native-baseline.ts --library <libyore-skia.dylib> --out run.json
```

## Ceiling spike (Task 2)

A throwaway A/B on a scratch branch (deleted) that measures the most the plan
could win, with wrong pixels allowed. Behind `localStorage["yore.skia.ceilingSpike"]`
(toggled in-page after the app set is open, so the surface already holds a full
frame), `#drawSurface` (a) skipped `canvas.clear`, (b) skipped drawing every tree
whose picture came out `reused` or `held` (a window raster reuse; a display-list
`reused`), so only trees that really re-recorded, repainted damage or painted
`direct` drew, and (c) in the browser `present()` copied only the union of the
painted trees' bounds (plus the 16 px gutter). The decision tree still ran for
every tree, so the spike keeps the plan's `prepare()` cost and removes only the
blit, the clear and the full-surface copy. Native has no partial present to
fake, so only the compose saving is measured there.

Same app set and loads as the baseline, browser GPU (ANGLE Metal, M1 Pro, dpr 1,
1440x900), a fresh profile per run, runs interleaved off/on on a shared machine.
`CPU` is `compose + present`; `Total` is the whole frame sample. Hover load, ms,
p50 / p95. The SwiftShader row was not repeated: the baseline showed the same
CPU cost on both renderers.

### Browser, full set (Mail open)

| Run | Spike | Frames | CPU (compose+present) | Total |
| --- | --- | ---: | --- | --- |
| 1 | off | 349 | 2.51 / 3.20 | 3.57 / 4.30 |
| 2 | off | 349 | 2.54 / 3.24 | 3.54 / 4.28 |
| 1 | on | 349 | 2.18 / 3.01 | 2.98 / 3.84 |
| 2 | on | 349 | 2.23 / 3.07 | 3.04 / 4.01 |

p95 CPU 3.22 -> 3.04 ms (**-6%**), p95 total 4.29 -> 3.93 ms (-8%). Idle and drag
move the same way (idle p95 CPU 2.78/3.04 -> 3.01/3.26, drag 3.86/3.94 ->
3.65/3.62: within noise).

### Browser, no Mail (hover frames are event-driven)

| Run | Spike | Frames | CPU (compose+present) | Total |
| --- | --- | ---: | --- | --- |
| 1 | off | 63 | 3.50 / 5.48 | 5.22 / 8.27 |
| 2 | off | 63 | 3.72 / 6.15 | 5.69 / 9.54 |
| 3 | off | 60 | 2.79 / 6.81 | 4.36 / 9.55 |
| 4 | off | 61 | 3.97 / 5.69 | 6.11 / 8.21 |
| 1 | on | 64 | 2.47 / 3.95 | 3.30 / 5.08 |
| 2 | on | 62 | 2.40 / 3.84 | 3.20 / 5.07 |
| 3 | on | 61 | 2.12 / 3.79 | 2.74 / 4.95 |
| 4 | on | 61 | 1.82 / 3.54 | 2.38 / 4.55 |

p95 CPU 6.03 -> 3.78 ms (**-37%**), p95 total 8.89 -> 4.91 ms (-45%). Every on-run
beats every off-run. Frame count and interval do not change (hover still draws
only when the hovered row changes). The save is small in absolute terms (about
2 ms of a 16.7 ms frame) and `present` CPU was already 0.1-0.3 ms, so the
spike's partial copy cannot show a GPU or compositor saving: CPU submission time
is all this measures.

### What is left in the full-set frame

With the spike on, the Mail-open desktop draws ONE tree per frame: the taskbar
(a `direct` display-list root, 1440x28). Timing `paintCached` per tree: the
~12 skipped trees cost 0.11 ms per frame in total (decision only), the one
painted tree 2.0 ms per frame. So the full-set frame is dominated by the taskbar
painting `direct` every frame, which output damage does not remove (it could
only bound its rect). Why the taskbar paints `direct` (and why Mail keeps
the desktop redrawing at all) was not investigated.

### Native Metal, full set

2x scale, 2048x1440. p50 / p95, hover load; idle and drag give the same
picture. "Budget" is the shared window-picture LRU (`PictureBudget`, 64 MiB).

| Run | Spike | Budget | Interval | Compose | Total | Pictures |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | off | 64 MiB | 20.86 / 25.41 | 13.52 / 15.07 | 18.69 / 20.31 | 10 recorded, 4 direct |
| A2 | off | 64 MiB | 22.38 / 28.57 | 14.48 / 15.88 | 20.06 / 21.60 | 10 recorded, 4 direct |
| A+ | on | 64 MiB | 22.26 / 27.87 | 14.56 / 15.88 | 20.11 / 21.30 | 10 recorded, 4 direct |
| B1 | off | 1 GiB | 8.50 / 10.89 | 3.06 / 3.69 | 8.05 / 8.86 | 10 reused, 4 direct |
| B2 | off | 1 GiB | 8.45 / 11.05 | 3.18 / 3.86 | 7.62 / 8.87 | 10 reused, 4 direct |
| C1 | on | 1 GiB | 8.58 / 11.26 | 3.14 / 3.91 | 8.21 / 8.78 | 10 reused, 4 direct |
| C2 | on | 1 GiB | 8.55 / 11.60 | 3.14 / 3.92 | 8.11 / 8.90 | 10 reused, 4 direct |

- **The spike alone does nothing natively (A+ vs A, C vs B).** With the shipped
  64 MiB budget no window picture survives a frame: all 10 windows are
  `recorded` every frame (`damageDebug`: `cached: false`, `misses` climbing), so
  there is nothing "unchanged" to skip. Ten windows at 2x are well over 64 MiB, and
  an LRU walked in the same order every frame evicts each raster just before it
  is needed again.
- **Raising the budget to 1 GiB (no spike) is the big native win:** p50 interval
  21.6 -> 8.5 ms (-61%), compose 14.0 -> 3.1 ms (-78%), 46 -> 117 frames per
  second. That is a picture-budget fix, not output damage.
- On top of that fix the spike adds nothing (compose 3.1 -> 3.1 ms): the 4
  `direct` display-list roots (desktop, vignette, taskbar, desktop surface; the
  first three cover the screen) paint every frame in both configurations and are
  the whole remaining compose cost.

### Decision: **NO-GO** as the gate is written (marginal in the browser)

Gate (Ruling R4): hover p95 CPU total down at least 25% in the browser (no-Mail
AND full set), OR native full-set p50 interval or compose down at least 25%.

| Check | Result | Passes |
| --- | --- | --- |
| Browser no-Mail hover p95 CPU | -37% | yes |
| Browser full-set hover p95 CPU | -6% | **no** |
| Native full-set p50 interval, spike on vs off (same budget) | +1% | **no** |
| Native full-set p50 compose, spike on vs off (same budget) | +1% | **no** |

Read strictly (both browser sets must pass), no branch is met. Read leniently
(either browser set), the no-Mail result alone would be a Go, so the controller
can overrule; what the numbers say about value:

- The ceiling of the plan is about 2 ms of CPU on an event-driven hover frame
  and about 0.2 ms on a Mail-open frame, on a 16.7 ms budget. The GPU or
  compositor saving of a partial present was not measurable here.
- The larger, separate wins this spike found are outside the plan: the native
  picture budget (-61% interval) and the taskbar painting `direct` every frame
  (the whole browser full-set compose floor). Both should be ticketed and are
  likely to change the plan's value, so re-measure the ceiling after them before
  building the damage machinery.
- Nothing from the spike ships; the diff is not kept.

The spike's `--spike` switches in the two baseline scripts (flip
`globalThis.__ceilingSpike.on` after the app set opens, plus a compose+present
column) lived on the scratch branch and were discarded with it.

## Frame cost Task 1: the picture budget keeps the current frame's pictures

`PictureBudget` (`sdk/platform/renderer/skia-picture-budget.ts`) now has frame
generations. `drawSurface` calls `windowPictures.beginFrame()` once per frame;
`reserve`/`touch` mark an owner used in that generation (a held picture drawn
through `#drawCachedPicture` touches too); `reserve` evicts, oldest first, only
owners the frame has not used. While the frame's own pictures exceed the 64 MiB
`limit`, the total may grow to a 512 MiB `ceiling`; past that the reservation
fails and the window paints direct, as before. `iconAtlasPictures` is
`(8 MiB, 8 MiB)`: a plain LRU, unchanged.

Native Metal, apple M1 Pro, 10 cores, 2x (2048x1440), full set, shipped defaults
(no limit override), p50 / p95 ms. Before = the "Full" rows above (hover/idle/drag,
spike run A1/A2 agree); after = two runs of
`scripts/perf/skia-output-damage-native-baseline.ts` on this commit (the second
run is the one with the new per-frame `pictures` tally).

| Load | Interval before | Interval after | Compose before | Compose after |
| --- | --- | --- | --- | --- |
| hover | 22.13 / 27.95 | 9.22 / 19.79 and 9.01 / 19.86 | 14.39 / 16.44 | 2.87 / 12.19 and 3.00 / 12.62 |
| idle | 21.61 / 26.13 | 8.26 / 10.97 and 8.30 / 10.76 | 14.23 / 15.97 | 2.67 / 3.14 and 2.73 / 3.26 |
| drag | 22.17 / 26.39 | 14.39 / 20.50 and 14.45 / 20.91 | 14.47 / 15.86 | 7.46 / 12.50 and 7.49 / 12.73 |

- Idle lands on the 1 GiB experiment (8.5 / 3.1 ms): per frame, 9.98 window/list
  pictures `reused`, 4.00 `direct`, 0.01 `recorded` (was 10 `recorded` every frame).
- Hover and drag still record a window or two per frame (hover 1.15, drag 2.36
  recorded; the hovered or dragged window really changes), and their p95 is
  that window's record cost.
- Remaining idle compose (about 2.7 ms) is the 4 `direct` display-list roots.

## Frame-cost diagnosis (frame-cost Task 2)

Diagnosis only: nothing below changes how anything paints.

### The instrument

`localStorage["yore.skia.paintTraceDebug"]="1"` (then reload) turns on the
paint-outcome trace (`sdk/platform/renderer/skia-paint-trace.ts`):
`yoreSkiaPaint.reset()`, `.frames()` (a ring of the last 240 frames) and
`.dump()` (`[skia-paint]`, per root and per cause). Each frame holds:

- `paints`: one entry per root, where the renderer chose its outcome
  (`paintCached` for windows, `#paintDisplayList` for other roots):
  `reused`, `repainted` (damage repaint in the cached raster), `recorded`,
  `held`, or `direct:<reason>` with reason `caching-off`, `mirrors`,
  `painter-animating`, `motion`, `samples-surfaces`, `misses` or `budget`. The
  detail names the nodes responsible (the animating node with its animation
  kind and period and its nearest named ancestor; the sampled surfaces; the
  moving nodes and properties), or what changed for a re-record. The root's
  label is its kind, role, name and box.
- `causes`: every call that asked for this frame, raised since the previous
  one: `apply root=<id> <type>#<node>{<keys>}…`, `command:<type>`,
  `target.invalidate` (the renderer's own requests), `mount`/`unmount`,
  `preferences`, `geometry`, `fonts`, `windowEffects`/`desktopEffects`, and
  `animate:<which>` (the frame that just drew asked for another because
  `mirrors`, `desktopEffects`, `windowEffects` or `tree#<root>:painter|motion`
  is still animating). Each carries the immediate caller and the two nearest
  stack frames above the renderer.

Both perf scripts take `--paint-trace` and add each load's dump to their
output. With the flag off nothing reads a clock, builds a string or captures
a stack. With it on, every cause captures an `Error().stack`, which shows on a
pointer load (natively 3,570 `target.invalidate` causes in 5 s of hover):
read timings from runs without the flag.

### Runs

| Run | Renderer | dpr | Cores | Set |
| --- | --- | --- | --- | --- |
| Browser | ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro), HeadlessChrome 156, 1440x900 | 1 | 10 | full (Mail open), and full minus Mail as the control |
| Native | Apple M1 Pro (Metal), Skia Ganesh, 1024x720 logical | 2 | 10 | full |

Same app set and loads as the baseline (Vite dev server, a fresh agent-browser
profile per run). Root ids differ between hosts; the roots are identified by
label.

### (a) The four `direct` display-list roots

Every frame of every load (240 of the 240 traced), both hosts:

| Root (label) | Browser, full set | Native, full set | Reason and responsible node |
| --- | --- | --- | --- |
| desktop (`#35 box 1440x900@0,0 children=234`) | `reused` 240 | `direct:caching-off` 240, `engine has no PictureRecorder` | native engine binding |
| vignette (`#504 box 1440x900@0,0 children=0`; native `#386`) | `reused` 240 | `direct:caching-off` 240, `engine has no PictureRecorder` | native engine binding |
| desktop icon surface (`#555 surface 1440x872@0,0 children=11`; native `#437`) | `reused` 240 | `direct:caching-off` 240, `engine has no PictureRecorder` | native engine binding |
| taskbar (`#505 surface 1440x28@0,872 children=7`; native `#387`) | `direct:painter-animating` 240, `animation:attention 1400ms #3411 box in #3416 box "Mail — 1 unread"` | `direct:caching-off` 240, `engine has no PictureRecorder; also painter-animating: animation:attention 1400ms #3281 box in #3286 box "Mail — 1 unread"` | browser: the attention animation; native: the engine binding first, the animation also sufficient |

- **Desktop, vignette and icon surface (native only): the native engine has no
  display lists.** `#paintDisplayList` paints direct when `kit.PictureRecorder`
  is missing, and the native CanvasKit stand-in
  (`sdk/platform/native/skia/ffi.ts`) binds no `PictureRecorder`,
  `drawPicture` or `getTotalMatrix`. In the browser (CanvasKit has them) the
  same three roots are `reused` on every frame. So on native these three
  full-screen roots repaint their whole tree every frame whatever changes;
  the fix is an SkPicture binding in the native host (`bindings.cc`/`ffi.ts`),
  not anything about the roots. Native trace line, idle:
  `35 #35 box 1024x720@0,0 children=175 {"direct:caching-off":240} 240x engine has no PictureRecorder`.
- **Taskbar: one looping authored animation makes the whole root paint
  direct** (the only `direct` root in the browser; natively the missing
  PictureRecorder already forces it, so removing the animation alone would
  leave all four native roots direct. The trace lists every reason that holds,
  in the order the renderer tests them.) The responsible node is a 6x6 box with a paint `animation`
  of kind `attention` (1400 ms loop), inside a tray icon. Any node with a
  looping `animation` style (and any indeterminate Progress, syncing badge or
  running control transition) sets `SkiaPainter.animating` for its root, and
  `#paintDisplayList` then re-walks and repaints the entire root every frame
  (1440x28, seven feature roots) to animate a 6x6 dot. The DOM renderer runs
  the same loop as a Web Animation. Provenance only: the node is the tray
  icon's attention dot (`shell/taskbar/tray-instance.ts`, `.bindVisible(attention)
  .attentionPulse(1400)`), visible because Mail's tray icon sets `attention`
  while the Inbox has unread mail (a fresh profile has one seeded letter).
  Hidden, it does not animate: in the no-Mail control the taskbar is `reused`
  on all 62 hover, 14 idle and 240 drag frames.

### (b) Why the Mail-open desktop draws every frame

Browser idle, full set: 348 frames in 5.8 s, interval p50/p95 16.67/16.67 ms.
The causes over the 240 traced idle frames:

```
"animate:tree#505:painter": 240
"apply root=1950 content#1964{text,styledText} semantics#1964{accessKey}": 4
"apply root=1950 content#1965{text,styledText} semantics#1965{accessKey}": 4
"apply root=505 content#521{text,styledText} semantics#523{label,description} semantics#521{accessKey} content#522{text,styledText} +1": 4
"command:canvas-surface root=1950": 4
"target.invalidate": 8
```

Every frame's cause is `animate:tree#505:painter`: the frame before it drew
the taskbar (#505), whose painter was still animating, so `performFrame`
rescheduled (`animate` in `skia-desktop-environment.ts`). Its stack is the
scheduler's own (`profileSkiaFrame <- dom-ui-scheduler.ts:47 <- dom-ui-scheduler.ts:28`):
nothing in the app or kernel asks; no patch is re-sent. The last idle frame:

```
causes: [{ cause: "animate:tree#505:painter" }]
paints: 35 reused, 555 reused, 504 reused,
        505 direct:painter-animating "animation:attention 1400ms #3411 box in #3416 box \"Mail — 1 unread\""
```

So the chain is: **Mail's unread count → its tray icon's `attention` flag →
the tray view shows a dot with a looping `attention` paint animation → the
taskbar's painter is `animating` → (1) the taskbar root paints `direct` every
frame and (2) the desktop schedules a frame every display frame, forever, at
the full display rate.** Generic mechanism: a looping authored paint
animation on any node keeps its root painting direct and the desktop drawing
at the display rate, however small the node and however slow the loop
(1.4 s here). Native shows the same chain (`animate:tree#387:painter` 240/240,
same node), though there every display-list root also paints direct for the
PictureRecorder reason above. Control: with Mail skipped, idle draws 14 frames in 5.8 s and its
causes are only the 1-per-second clock ticks below.

Side finding (not a cost here): about once a second the taskbar clock and
the Clock app send `apply` batches (`content#521{text,styledText}…`) whose
values have not changed. The retained scene keeps its revision for a repeated
value, so the taskbar's display list is still `reused`, but each batch still
schedules and draws a frame (the no-Mail idle frames).

## Frame cost Task 3a: an animating node no longer forces its display-list root direct

`#paintDisplayList` (skia-renderer.ts) no longer paints a root direct just
because its painter animates. When nothing else forces a direct paint, the
root keeps recording and reusing its display list under the usual inputs, and
each frame:

1. draws the list clipped *out* of the animating nodes' regions (one
   non-antialiased rect, or a path of up to four disjoint rects merged as
   window damage is, `addBoundedDamage`);
2. paints the root direct once, culled to the regions' bounds and clipped *in*
   to the same shape, so every pixel is painted once and in tree order.

The regions come from `animatedPaintExtent` (paint-extent.ts): the animating
node's subtree extent (the same walk as `paintExtents`, with the node's own
animation left out) plus its motion over the whole loop: `attention` scales
by the animation-frames table's maximum (1.3) about the box centre; `marquee`
shifts left by half the box; `spin` z turns about the centre; `spin` y
(the Throbber) is bounded through its perspective divide; `pulse` and
`background-pulse` do not move. `paint-extent.test.ts` samples 64 instants of
each loop and checks that the bound holds the mapped corners. The root still
paints direct, traced `direct:painter-animating` with the reason, when an
animating node's extent cannot be bounded (a transform or animation on an
ancestor, a nested animation, a `spin` y too close to its pole) or the
regions cover more than half the root. The culled paint passes
`PaintCull.settlesAnimation`, so the painter settles control transitions
as a full paint does (the one animation that ends on the clock alone; loops
and indeterminate Progress end through a scene change, which re-records): a
transition that ends stops the painter animating, and the list re-records
once (`changed: animating nodes`) so the transition's start frame it holds
is not shown again. The desktop still draws every display frame while
something animates. The trace now lists `painter-animating` only when the
animation alone would force a direct paint, so the native taskbar line of
the Task 2 diagnosis no longer carries its `also painter-animating`
qualifier.

`yore.skia.damageVerify` now checks this path too: each such frame is drawn
both ways into scratch surfaces of the root's box (16 px gutter) with the
painter's clock pinned to one instant, and compared (`[skia-damage]
displayList #<id>: …`). `scripts/perf/skia-output-damage-baseline.mjs
--damage-verify` sets the flag and tallies the checks per load.

Browser, ANGLE Metal (Apple M1 Pro), HeadlessChrome 156, 1440x900, dpr 1,
10 cores, Vite dev server, full set with Mail open, fresh profile per run.
Before = this branch at 5dedcbd (Task 2); after = the committed code
(e89acb339 plus test-only changes), two runs. Frame total (`duration`) and
compose, p50 / p95 ms. The interval is 16.67 / 16.67 in every row: the
attention dot is a real animation, so the desktop still draws every display
frame.

| Load | Total before | Total after | Compose before | Compose after |
| --- | --- | --- | --- | --- |
| hover | 3.56 / 4.28 | 2.83 / 4.00 and 2.61 / 3.99 | 2.38 / 3.05 | 1.52 / 2.45 and 1.45 / 2.49 |
| idle | 3.59 / 3.87 | 2.76 / 3.34 and 2.45 / 3.92 | 2.33 / 2.52 | 1.47 / 1.72 and 1.33 / 2.24 |
| drag | 4.88 / 5.42 | 4.36 / 6.26 and 3.82 / 4.38 | 3.45 / 3.82 | 2.81 / 4.10 and 2.52 / 2.93 |

Compose saves about 0.9 ms per frame at p50 (the Task 2 estimate was about
2 ms). All runs were on one shared machine and were not interleaved, so read
the p95 cells as noisy. These numbers match two earlier runs of a draft that
also pruned loop state in the culled paint (hover compose p50 1.46 and 1.36):
in this layout the dot is always visited, so the two variants paint the same.

Damage verify and paint trace, dpr 1. Two `--paint-trace --damage-verify`
runs on the committed code; their timings are not used.

- **Taskbar** (`#505 surface 1440x28`), per 240 traced frames:

  | Load | `reused` (`animating extents: 1`) | `direct:motion` | `recorded` |
  | --- | ---: | ---: | ---: |
  | hover | 225 and 224 | 14 and 15 | 1 |
  | idle | 239 and 240 | 0 | 1 and 0 |
  | drag | 225 and 239 | 14 and 0 | 1 |

  The `recorded` frames are a first record or `changed: scene,layout`. The
  `direct:motion` frames come from `#539 box [brightness]`, a widget motion
  in the taskbar and Task 3's other cause.
- **No load** shows `direct:painter-animating`.
- **Damage verify**: 935 and 970 display-list checks, and 69 and 68 window
  checks. 0 differ.

Damage verify at dpr 2 (real `--force-device-scale-factor=2`, viewport
1440x900, `devicePixelRatio` 2):

- **The verify result is clean.** 83 display-list checks and 273 window
  checks over the three loads, 0 differing. The taskbar shows no
  `direct:painter-animating`.
- **Why the display-list checks are so few.** At dpr 2 the taskbar records
  on most frames instead of reusing. Over hover, idle and drag in a trace-only
  run: 180, 159 and 188 records out of 240, and 60, 81 and 52 reuses (all
  `animating extents: 1`).
- **The churn is not caused by this change.** A control run at 5dedcbd at
  dpr 2 shows it on the other display lists:
  - the vignette (`#504`) gets `first record` on 107, 107 and 142 of 240
    frames: its list was dropped between frames;
  - the icon surface (`#555`) gets `changed: paint` on 78, 80 and 79.

  The taskbar was direct there, so it showed none of this. It now has a
  list, so it joins the same churn: `first record` and `changed: paint`.
  The compose cost is a wash at dpr 2 (current vs control, p50 compose):
  hover 7.44 vs 7.24, idle 8.41 vs 8.56, drag 8.11 vs 7.47.
- **Both causes are still open.** Something drops display lists between
  frames at dpr 2, and the root's paint revision keeps bumping. The first
  may be the picture budget evicting lists that the frame has not reached
  yet. These are the next things that block dpr-2 reuse. Neither has been
  investigated.

To run at a real dpr 2, `set viewport` must carry the scale
(`set viewport 1440 900 2`). A bare `set viewport 1440 900` resets
`devicePixelRatio` to 1 despite the launch argument; a first dpr-2 attempt
measured dpr 1 that way.

Native is unchanged. Its display-list roots stay `direct:caching-off` until
the host binds a PictureRecorder (Task 3b).

## Frame cost Task 3b: the native host records and replays SkPictures

The native binding (`sdk/platform/native/skia/{abi.h,bindings.cc,ffi.ts}`)
now has CanvasKit's `PictureRecorder` (`beginRecording(bounds)` returns a
full canvas wrapper the recorder owns and releases at finish or `delete()`;
`finishRecordingAsPicture()`), a picture (`approximateBytesUsed()`,
`delete()`), `canvas.drawPicture(picture)` and `canvas.getTotalMatrix()`
(nine floats, row-major). A C++ `Canvas` handle is backed either by a
surface or by an open recording; every draw entry point goes through the
same `canvas(h)`, so paragraphs, images, SVG, clips (incl. `Difference`)
and the text-shadow path record unchanged. A recording canvas makes no
surface (as in CanvasKit) and refuses effect meshes by name. Pictures are
owner resources: released once (a second `delete()` is a no-op) and by the
owner's `dispose()`. A GPU image inside a picture holds its own reference
to the `GrDirectContext`, and `~MetalHost` abandons the context
(`releaseResourcesAndAbandonContext`), so a picture deleted after its
window closed is memory-safe; in practice display lists reference only
raster images (masks, decoded images), since mirrors and sampled surfaces
force `direct`.

Two side effects are deliberate: with `getTotalMatrix` the native painter
now bounds glyph filter layers as the browser does (`glyphFilterBoundsSupported`),
and with `PictureRecorder` native vector masks take the browser's recorded
path (`SharedMasks.realize`). `ys_canvas_read` gained an alpha argument so
`readPixels` accepts Premul: `yore.skia.damageVerify` reads its scratch
surfaces premultiplied and could not run natively before. The packaged
`/private/tmp/yore-package-ffi/libyore-skia.dylib` (Nov 1) predates these
symbols and no longer loads with this `ffi.ts`; rebuild it.

**A mask fix the binding exposed.** SkPicture replay does not call
`SkiaMasks.draw`, so a replayed list left the masks it drew the oldest
entries in `windowPictures`. At scale 2 the frame's own windows already
exceed the 64 MiB limit (probe: 99.6 MiB, 213 owners), so every
reservation evicted them; the next re-record found them gone, restored
them, and each restore invalidated every root sharing the icon. Measured
with a reserve/release probe over the full set: windows reserved 314–397
times in one run (6–61 before this task). `#paintDisplayList` now collects
the mask entries a recording draws (`SharedMasks.collectMasks`) and touches
them on reuse, as it already did for atlas pages.

Native Metal, Apple M1 Pro, 10 cores, 1024x720 logical at scale 2
(2048x1440), full set with Mail open, p50 / p95 ms. Before = two runs on
the parent commit with its library (`sdd-task1-ffi`; the first run was the
machine's first warm-up and is noisier); after = two plain runs on this
commit (no trace, no verify).

| Load | Interval before | Interval after | Compose before | Compose after |
| --- | --- | --- | --- | --- |
| hover | 16.26 / 26.76 and 8.72 / 19.10 | 8.63 / 17.90 and 8.93 / 17.08 | 7.92 / 16.94 and 3.64 / 10.88 | 1.08 / 11.18 and 1.10 / 10.59 |
| idle | 8.50 / 11.91 and 8.56 / 11.72 | 8.51 / 10.44 and 8.41 / 10.36 | 3.50 / 4.26 and 3.79 / 4.61 | 0.91 / 1.11 and 0.89 / 1.74 |
| drag | 17.46 / 26.82 and 17.41 / 25.92 | 11.36 / 18.85 and 10.90 / 17.51 | 9.22 / 16.54 and 9.69 / 15.93 | 6.41 / 11.72 and 5.80 / 10.99 |

The idle interval stays at the 120 Hz display rate: the taskbar's attention
dot still animates (Task 3a repaints only its extent). Per frame, idle:
13.98 pictures `reused`, 0.01 `recorded`, no `direct` (was 4 `direct`).

Paint trace (`--paint-trace --damage-verify --pixel-check`), 240 traced
frames per load:

| Root | hover | idle | drag |
| --- | --- | --- | --- |
| desktop `#35` | `reused` 240 | `reused` 240 | `reused` 240 |
| icon surface `#437` | `reused` 240 | `reused` 240 | `reused` 240 |
| vignette `#386` | `reused` 227, `recorded` 13 (`first record`) | `reused` 240 | `reused` 138, `recorded` 102 (`first record`) |
| taskbar `#387` | `reused` 200 (`animating extents: 1`), `direct:motion` 27, `recorded` 13 | `reused` 240 (`animating extents: 1`) | `reused` 118, `recorded` 102, `direct:motion` 20 |

`damageVerify`: `displayList` 318 / 462 / 122 checks, 0 differing.
`window` 73 / 9 / 152 checks, 20 / 1 / 50 differing: the window
damage-repaint path, never runnable natively before (no Premul read), so
there is no native control; not classified here.

**Pixels.** `--pixel-check` screenshots (`screenshotPixels`) a cached frame,
an adjacent cached frame (control), a frame with `yoreSkiaPictures.enabled(false)`
(every root, windows included, direct) and a re-recorded frame. Outside
the window frames (the desktop, icon surface, taskbar and vignette) cached
and direct are identical in every run: 0 differing pixels (full set, and
`--skip mail,clock` twice). Inside windows they differ (10–22k px), and do
on the parent commit too (16,111 px): the direct frame is missing window
icon masks. That is the same sweep: with ten windows over the limit, each
mask restore's reservation evicts other masks the frame has not drawn yet,
so a direct paint shows icons missing until their restores land. One
cached-vs-direct taskbar difference seen right after re-enabling caching
(icons missing in the freshly recorded list) is that transient; 1.5 s
later the taskbar rows are identical again.

**Still open: the picture-budget sweep at scale 2.** In `reserve`, once the
frame's protected owners alone exceed `limit`, the eviction loop never
reaches its `break` and evicts every owner the frame has not used yet:
masks drawn only when a window re-records, and display lists drawn later in
the frame (the vignette's `first record` under hover and drag; the same
churn the Task 3a dpr-2 browser run saw). Timings above are better than
before on every load regardless, so it is left for a follow-up: touch every
tree the frame will draw at `beginFrame`, stop evicting once the protected
set alone exceeds `limit`, or scale the limit with dpr².

Reproduce: `bun scripts/perf/skia-output-damage-native-baseline.ts --library <dylib> [--paint-trace] [--damage-verify] [--pixel-check]`.

## Frame cost Task 3c: a batch that changes nothing draws no frame

`SkiaWidgetRenderer.apply` now answers whether the batch changed anything it
draws or lays out: the scene revision moved, a Check or Slider patch was held
back for the next paint's projection, window paper changed, or focus /
pressed / key-pressed moved during reconciliation. Any doubt answers true. The
desktop environment (and the single-canvas host) call `invalidate()` only on
true; the environment inspects no patch. Anything else `apply` does that
matters (image loads, mask arrival, scroll reconciliation, editors) already
invalidates itself.

Measured: browser, SwiftShader (ANGLE Vulkan), dpr 1, 10 cores, 1440x900, full
app set minus Mail and Clock (`--skip mail,clock --paint-trace`), idle load,
5.8 s wall.

| | frames per 5 s | causes |
|---|---|---|
| before (every apply invalidates), 5.8 s idle | 5.2 (6 in 5.8 s) | 6x `apply root=505 content#521{text,styledText} …` (taskbar clock, value unchanged) |
| after, same 5.8 s window | 9.5 (11 in 5.8 s) | the taskbar tray pulse (`animate:tree#505:motion`, Task 3a's extent repaint); no clock applies |
| after, 25.8 s idle | 6.2 (32 in 25.8 s) | 28 `animate:tree#505:motion` and 3 `apply … paint#539{brightness}` (tray pulse), 1 clock apply (a changed minute) |

The pulse is the same in all three; its frames land at the start of the short
window and thin out over the long one. Clock-caused frames per 5 s: 5.2 before,
0 after in the same window, 0.2 after in the long one (the minute changing).

So the clock's re-sent values cost 0 frames now; the one clock apply in 25.8 s
is the minute actually changing. With the Clock app left in (it shows seconds),
`apply … content#1964{text,styledText}` still draws once a second because that
text really changes, and its `command:canvas-surface` draws too; the unchanged
sibling `content#1965` apply that used to draw as well is gone (12 -> the
changed ones only). The remaining idle frames are the tray pulse, not this task.

## Frame cost Task 3d: display-list pictures stay cached at device scale 2

**Result: the dpr-2 churn Task 3a found is gone, and no renderer change was
needed for it.** Two commits that landed after that measurement fixed it:
253b14f07 (replayed lists touch the masks they drew) and 4b11d9e7f (the
picture budget stops sweeping once the frame alone exceeds its limit; masks
get their own `maskPictures` budget). This task measured that, attributed
each half of the churn to one of them, extended the trace so an eviction
reads as `evicted` instead of `first record`, and pinned both halves with a
renderer test.

All runs: browser, ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro),
HeadlessChrome 156, 10 cores, viewport 1440x900, Vite dev server, full set
with Mail open, a fresh agent-browser profile per run. dpr 2 is a real
`--force-device-scale-factor=2` with `set viewport 1440 900 2`, and every
run's environment reports `dpr: 2`. The control is 5a9ac31c5 (the end of Task
3a) in a scratch worktree; the middle run is 253b14f07; "now" is this commit.

### The cause, measured

The control at dpr 2 reproduces Task 3a's churn (`--paint-trace`, 240 traced
frames per load):

| Root | hover | idle | drag |
| --- | --- | --- | --- |
| vignette `#504 box 1440x900` | recorded 159 (`first record` 159) | recorded 148 (`first record` 148) | recorded 162 (`first record` 162) |
| icon surface `#555 surface 1440x872` | recorded 63 (`changed: paint` 63) | recorded 59 (`changed: paint` 59) | recorded 79 (`changed: paint` 79) |
| taskbar `#505 surface 1440x28` | recorded 159 (`first record` 96, `changed: paint` 63) | recorded 146 (`first record` 81, `changed: paint` 65) | recorded 162 (`first record` 139, `changed: paint` 23) |

`changed: paint` is the masks. The idle load's frame causes include 7,437
`target.invalidate` calls, and every one comes from an icon mask coming back:

```
"SkiaTree.invalidateNode … <- SkiaTree.cachedBase [as invalidate] … <- SkiaMasks.restored (/sdk/platform/renderer/skia-masks.ts:785:9)": 5077,
"SkiaTree.invalidate … <- SkiaTree.painter.SkiaPainter.rasterizeSvg [as invalidate] … <- SkiaMasks.invalidate (/sdk/platform/renderer/skia-icons.ts:25:86)": 2360
```

At scale 2 the window rasters alone exceed the 64 MiB limit. Masks were
charged to the same `windowPictures` budget, and a window that replays its
raster never draws, and so never touches, the masks inside it. Any
reservation swept them. Each one restored asynchronously, and `restored`
invalidated every root showing that icon, which bumped its `#paintRevision`.

`first record` is the budget. The vignette has no children and nothing that
could change its inputs, yet it lost its list on about two-thirds of frames.
Before 4b11d9e7f a reservation swept every owner the current frame had not
used yet. The vignette and the taskbar draw after the windows, so any record
before them in the frame (a window, or the icon surface re-recording for its
mask) evicted their lists, even when nothing could bring the total under the
limit.

The middle run, at 253b14f07 (masks touched by replayed lists, still in the
shared budget, old sweep), splits the two:

```
hover  #504 {"recorded": 21, "reused": 219}  {"first record": 21}
       #555 {"reused": 240}
drag   #504 {"recorded": 175, "reused": 65}  {"first record": 175}
       #505 {"recorded": 175, "reused": 65}  {"changed: paint": 82, "first record": 93}
       target.invalidate: SkiaMasks.restored 2797, SkiaMasks.invalidate 2686
```

The icon surface now replays, because its list touches its masks. Masks
inside window rasters are still swept, though, and the vignette still loses
its list. 4b11d9e7f removes both.

On b950beede (`--paint-trace`, before this commit's trace change; the
verify run on this commit agrees), every display-list root is `reused` on
every traced frame, apart from one real `changed: scene,layout` re-record of the taskbar:

```
hover  #504 {"reused": 240}  #555 {"reused": 240}  #505 {"reused": 239, "recorded": 1}  ("animating extents: 1": 239)
idle   #504 {"reused": 240}  #555 {"reused": 240}  #505 {"reused": 225, "direct:motion": 14, "recorded": 1}
drag   #504 {"reused": 240}  #555 {"reused": 240}  #505 {"reused": 240}
```

The 14 `direct:motion` frames are the tray pulse's brightness motion
(`#539 box [brightness]`), the same as at dpr 1. No `target.invalidate` comes
from `SkiaMasks` in any load.

### Instrument: `evicted` vs `first record`

The trace used to describe a list the budget had dropped as `first record`,
because the release cleared its inputs. `PictureBudget.reserve` now calls
`releasePicture("evicted")` and counts evictions (`windowPictures.evictions`,
`maskPictures.evictions`, both shown in `yoreSkiaPictures.memory()`). A
display list that records again after an eviction is traced `recorded`
`evicted`, and a window raster `evicted` (or `evicted; changed: …`).

### Test

`skia-display-list-budget.test.ts` (CPU CanvasKit, gf-22, scale 2) composes
three windows (one shows an icon), a full-surface display-list root drawn
last that shows the same icon, and a window resized every other frame. The
limit is set below what the frame's windows already hold. Over six frames the
test asserts: the resized window `recorded` on its resize frames, everything
else `reused`, and the replayed list identical to the root painted direct
(0 differing bytes). A second test checks the `evicted` detail. RED was
taken by reverting each fix in the working tree:

| Code | still window | display-list root |
| --- | --- | --- |
| this commit | `reused` ×6 | `reused` ×6 |
| old sweep (`const sweep = true`) | `reused` ×6 | `recorded (evicted)`, `reused`, ×3 |
| old sweep + masks in `windowPictures` (= 253b14f07) | `reused`, `recorded (changed: paint)`, ×3 | `recorded (evicted)`, `recorded (changed: paint)`, ×3 |

The reverted code reproduces both browser signatures.

### Numbers

Compose p50 / p95 ms, no trace or verify flags:

| Load | dpr 2 before (5a9ac31c5) | dpr 2 now | dpr 1 before (5a9ac31c5) | dpr 1 now |
| --- | --- | --- | --- | --- |
| hover | 7.37 / 14.33 | 1.56 / 2.13 | 1.38 / 2.06 | 1.43 / 2.12 |
| idle | 7.22 / 14.01 | 1.52 / 1.66 | 1.42 / 1.54 | 1.53 / 1.68 |
| drag | 7.48 / 14.05 | 2.64 / 3.00 | 2.56 / 2.98 | 2.80 / 3.16 |

dpr 2 now costs what dpr 1 does. The dpr-1 differences (+0.05 to +0.24 ms)
come from runs that were not interleaved, on a shared machine. Frame total p50
at dpr 2 went from 9.35, 9.33 and 9.39 to 2.78, 2.75 and 4.00.

Damage verify at dpr 2 (`--paint-trace --damage-verify`, this commit) ran
684 checks over the three loads (624 display-list, 60 window), with 0
differing.

Not in scope, and not dpr-specific: the dragged Filer window (`#3444`)
alternates `recorded` (`changed: origin`, `changed: origin,width`) and
`direct:misses` during the drag at both dpr 1 and dpr 2. That window really
moves and resizes.

## Frame cost Task 4: final numbers and output-damage decision

Re-measurement after every frame-cost fix (picture budget, animating roots,
native SkPicture, no-op batches, dpr-2 pictures) at `0ce9153a8`, then the
ceiling spike re-run on top of it. Same scripts, app set and loads as the Task 1
baseline; a fresh agent-browser profile per browser run; Vite dev server.

| Run | Renderer | dpr | Cores | Surface |
| --- | --- | --- | --- | --- |
| Browser GPU | ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro), HeadlessChrome 156 | 1 | 10 | 1440x900 CSS |
| Browser GPU, dpr 2 | same, `--force-device-scale-factor=2` and `set viewport 1440 900 2` | 2 | 10 | 1440x900 CSS, 2880x1800 px |
| Native Metal | Apple M1 Pro (Metal), Skia Ganesh, SDL3 window, FFI built from this tree | 2 | 10 | 1024x720 logical, 2048x1440 px |

One shared MacBook Pro (other agents running), so sub-millisecond differences
and any single p95 are noise; each cell below is the mean of the runs listed.

### Before / after

"Before" is the Task 1 baseline above (`3e34cd5bb`). Interval / compose / total,
ms, p50 / p95. After = mean of 2 runs.

**Native Metal, full set (Mail open)**

| Load | Frames before -> after | Interval before | Interval after | Compose before | Compose after | Total before | Total after |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hover | 258 -> 693 | 22.13 / 27.95 | 8.23 / 10.63 | 14.39 / 16.44 | 1.04 / 1.72 | 19.85 / 21.99 | 7.79 / 9.09 |
| idle | 263 -> 693 | 21.61 / 26.13 | 8.16 / 10.65 | 14.23 / 15.97 | 1.04 / 1.17 | 19.68 / 21.27 | 7.90 / 9.14 |
| drag | 257 -> 691 | 22.17 / 26.39 | 8.32 / 11.21 | 14.47 / 15.86 | 1.17 / 2.74 | 19.99 / 21.50 | 7.87 / 10.33 |

The interval is now the display's (120 Hz, 8.3 ms): the desktop is no longer
CPU-bound, and with Mail open it still draws every frame (the tray pulse), so
the frame count rises with the rate. Per frame, 13.9 pictures `reused`, 0.01
`recorded`.

**Native Metal, Filer only**

| Load | Frames before -> after | Interval before | Interval after | Compose before | Compose after |
| --- | --- | --- | --- | --- | --- |
| hover | 70 -> 37, 64 | 18.50 / 254.10 | 42 / 728 (noisy: 52 / 1006 and 32 / 451) | 2.52 / 5.49 | 1.99 / 3.83 (2.78 / 5.82 and 1.21 / 1.83) |
| idle | 33 -> 0, 0 | 8.43 / 1003.53 | no frames | 1.96 / 9.70 | no frames |
| drag | 303 -> 315 | 16.05 / 20.22 | 17.54 / 19.46 | 2.96 / 3.44 | 1.75 / 2.33 |

An idle Filer-only desktop now draws nothing (0 frames in 5.8 s, twice). The
drag interval went 16.05 -> 17.5 ms p50 while compose and total fell (total
4.88 -> 3.3 ms p50); that is the sweep's 60 Hz input against 120 Hz frames, not
investigated further.

**Browser GPU, dpr 1** (before = the baseline's "GPU" rows)

| Set | Load | Frames before -> after | Compose before | Compose after | Total before | Total after |
| --- | --- | --- | --- | --- | --- | --- |
| Full (Mail) | hover | 349 -> 349 | 2.43 / 3.18 | 1.38 / 2.19 | 3.57 / 4.35 | 2.52 / 3.48 |
| Full (Mail) | idle | 349 -> 348 | 2.41 / 2.68 | 1.40 / 1.58 | 3.57 / 4.15 | 2.59 / 2.93 |
| Full (Mail) | drag | 349 -> 349 | 3.41 / 3.69 | 2.55 / 3.05 | 4.75 / 5.14 | 3.92 / 4.55 |
| No Mail | hover | 72 -> 63, 62 | 2.36 / 4.19 | 1.95 / 2.69 | 3.81 / 6.40 | 3.13 / 4.06 |
| No Mail | idle | 16 -> 27, 27 | 3.31 / 8.68 | 2.39 / 3.02 | 5.99 / 11.29 | 4.06 / 4.94 |
| No Mail | drag | 286 -> 295, 287 | 2.50 / 3.62 | 2.45 / 2.97 | 3.81 / 5.25 | 3.73 / 4.38 |

The browser was not CPU-bound to begin with, so the win is 1 ms of CPU per
frame, not a frame-rate change. Two things did not move and are stated plainly:
the Mail-open desktop still draws every frame (the tray attention pulse is a
real animation; only the taskbar's animating extent repaints now), and the
no-Mail idle load draws more frames than the baseline (16 -> 27 in 5.8 s; the
Clock app's seconds are one source, the rest was not attributed here).

**Browser GPU, dpr 2, full set.** No Task 1 baseline exists at dpr 2; the
earliest is Task 3d's control (`5a9ac31c5`, the end of Task 3a), compose p50 /
p95: hover 7.37 / 14.33, idle 7.22 / 14.01, drag 7.48 / 14.05. Now (2 runs):
hover 1.58 / 2.35, idle 1.57 / 2.00, drag 2.82 / 3.39; total p50 2.82, 2.85,
4.23 (was 9.35, 9.33, 9.39). dpr 2 costs what dpr 1 costs (1.38 / 1.40 / 2.55).

### Ceiling spike, re-run

Re-applied the spike (`ceiling-spike-2.diff` in the SDD folder, not in the
repo) on a scratch branch off this commit, measured, and deleted the branch.
Behind a flag toggled in-page after the app set is open, wrong pixels allowed:
(a) `#drawSurface` skips `canvas.clear`; (b) a window raster `reused`/`held`, or
a display-list `reused`, is not drawn; (c) in the browser `present()` copies
only the union of the painted trees' bounds (plus 16 px). The renderer changed
since the first spike, so two things differ from it: a display-list root with
animating nodes (the taskbar with the tray pulse) skips drawing its reused
picture and draws only the animating extents (the new code path), and the
picture-budget override is gone (the shipped budget now holds the pictures; the
first spike needed 1 GiB). Interleaved off/on runs, 3 to 4 per cell (a few runs
lost to harness failures), the spike flag off meaning the same tree with the
code present.

**Browser hover**, mean over runs of each run's p95 (CPU = compose + present;
total = whole frame sample):

| Set (GPU, dpr) | Spike | Runs | CPU p50 / p95 | Total p95 | CPU p95 per run |
| --- | --- | --- | --- | --- | --- |
| Full, dpr 1 | off | 4 | 1.55 / 2.46 | 3.64 | 2.92, 2.13, 2.48, 2.31 |
| Full, dpr 1 | on | 4 | 0.74 / 2.05 | 2.74 | 1.54, 2.28, 2.33, 2.03 |
| No Mail, dpr 1 | off | 3 | 2.86 / 4.94 | 7.07 | 2.91, 7.10, 4.81 |
| No Mail, dpr 1 | on | 4 | 1.01 / 2.17 | 2.76 | 1.75, 2.07, 1.96, 2.90 |
| Full, dpr 2 | off | 3 | 1.75 / 2.43 | 3.67 | 2.39, 2.22, 2.67 |
| Full, dpr 2 | on | 4 | 0.83 / 1.52 | 2.05 | 1.43, 1.33, 1.33, 2.00 |

Idle and drag move the same way (full set, dpr 1: idle CPU p50 1.58 -> 0.73,
drag 2.81 -> 2.05; dpr 2: idle 1.74 -> 0.75, drag 2.93 -> 2.16). The no-Mail
"off" cell has an outlier run (p95 7.10) from machine load; against the clean
tree's two no-Mail runs (CPU p95 2.68 and 2.91, total 3.78 and 4.34) the "on"
gain is -22% CPU and -32% total.

**Native Metal, full set, hover** (idle and drag agree; compose is the spike's
only lever natively):

| Spike | Runs | Interval p50 / p95 | Compose p50 / p95 | gpuLatencyMs p50 |
| --- | --- | --- | --- | --- |
| off | 2 | 8.32 / 10.57 | 1.01 / 1.67 | 4.45 |
| on | 2 | 8.32 / 10.54 | 0.45 / 1.35 | 0.54 |

Compose p50 across loads: hover 1.01 -> 0.45, idle 0.94 -> 0.44, drag 1.06 ->
0.48. Native Filer only (hover) 1.25 -> 0.82, drag 1.55 -> 1.40.

### Decision: **GO** (the output-damage plan resumes at its Task 3)

Gate (Ruling R4): hover p95 per-frame CPU total down at least 25% in the browser
(no-Mail AND full set), OR native full-set p50 interval or compose down at
least 25%.

| Check | Off | On | Change | Passes |
| --- | --- | --- | --- | --- |
| Native full-set p50 compose, hover | 1.01 ms | 0.45 ms | **-55%** (idle -53%, drag -55%) | **yes** |
| Native full-set p50 interval | 8.32 ms | 8.32 ms | 0% | no (display-paced) |
| Browser no-Mail hover p95 CPU | 4.94 | 2.17 | -56% (-22% against the clean tree) | yes |
| Browser full-set hover p95 CPU, dpr 1 | 2.46 | 2.05 | -17% | no |
| Browser full-set hover p95 frame total, dpr 1 | 3.64 | 2.74 | -25% (24.7%) | at the bar |
| Browser full-set hover p95 CPU, dpr 2 | 2.43 | 1.52 | -37% | yes |

The native compose clause passes by a wide margin and holds in all three loads
and both runs, so the gate is met. The strict browser reading (both sets) still
misses by a hair at dpr 1 with Mail open, as in the first spike (-6% then,
-17% now), but dpr 2 and no-Mail pass it, so the browser result alone is also
close to a go.

What changed since the NO-GO is why it flipped: the first spike measured the
output-damage machinery on top of a 14 ms compose dominated by recording
every window every frame, and found nothing to save (+1%). With the budget,
animating-root, SkPicture and dpr-2 fixes in, the only compose left is the
clear, the blits of reused pictures and the full-surface copy, which is what
the spike removes: native compose falls by half, and the native GPU latency
falls from 4.45 to 0.54 ms (a latency, not a cost, but the sign that GPU work
goes with it).

Caveats for whoever resumes Task 3:

- The spike is a ceiling with wrong pixels. The real machinery pays for
  `prepare()`, the damage diff and the damaged-rect compose, so expect less.
- The absolute gain is small: about 0.6 ms of native compose and 0.4 to 0.9 ms
  of browser CPU per frame, against 8.3 ms (native) and 16.7 ms (browser)
  frame budgets. The native interval does not move at all, since it is
  display-paced; the win is CPU and GPU headroom, and power.
- The browser's `present` cost and any compositor saving of a partial copy
  were not measurable here (present CPU was already 0.1 to 0.3 ms).
- The no-Mail browser idle draws 27 frames in 5.8 s (16 at baseline); not
  attributed.

## GPU time (GPU-drag-idle Task 1)

Every number above is CPU time or a frame interval. This section adds the GPU
half of a frame, on both hosts, and says what each number includes.

### Instruments

**Native Metal** (`metal.mm` `MetalHost::measureGpu` and `GpuAttribution`,
`ffi.ts` `poll()`). **Opt-in:** `YORE_SKIA_GPU_TIME=1` in the process
environment when the window is created (`ffi.ts` passes it to
`ys_host_create` as a flag). Off, which is how a production desktop runs, Skia
draws on the raw Metal queue, no marker is committed and nothing is timed
(`gpuFrames` stays empty). The native baseline script and the GPU-time tests
set it. `YORE_SKIA_GPU_TIME_TRACE=1` adds `[native-gpu-time]` lines.

- `ys_frame_acquire` commits a **marker** command buffer (one empty blit pass:
  an empty buffer may get no timestamps) on `host->queue` after the drawable is
  acquired and before Skia records anything. The present buffer is committed
  after Skia's final submit and waits on the frame's drawing.
- Skia's own command buffers are visible after all: Ganesh takes every buffer it
  commits from the queue in its backend context (`GrMtlCommandBuffer::Make` →
  `[queue commandBufferWithDescriptor:]`), so the host hands Skia a forwarding
  wrapper (`YoreTimedCommandQueue`, an `NSProxy`) that adds a completed handler
  to each buffer it makes and logs its creation time (CPU) and its
  `GPUStartTime`/`GPUEndTime`. Everything else forwards to the real queue; the
  marker and present buffers come from the real queue. (The `gpuMs` removed in
  the first section failed because it read only the present buffer.)
- **Which buffers are a frame's.** A Skia buffer belongs to the first frame
  whose present was committed after the buffer was created: Ganesh records into
  one current buffer, created on first use after its previous submit and
  committed at the next flush, before that frame's present. GPU order does not
  identify them, measured twice:
  - The marker is no reliable start. In a first version that took the window
    from the marker, 4-6% of frames per load (42, 30, 35 of ~690) had no Skia
    buffer in it: the trace showed Skia's buffer (committed after the marker)
    starting 0.1-5.8 ms *before* the empty marker's `GPUStartTime`.
  - End order is no better. A second version assigned buffers by GPU end
    (ended after the previous present, by this one's); the two-frames-in-flight
    test then read 2 buffers for the first frame and 0 for the second: the
    second frame's clear finished before the first frame's present did.
- **Late spans.** Metal runs one queue's buffers in commit order but does not
  promise that every earlier buffer's completed handler has run when the present
  buffer's has. A span created before the previous measured present's commit
  that arrives after that frame was measured is counted in the next frame (in
  its busy time and its `lateSpans`), never dropped. (The second version dropped
  them.) A frame dropped unmeasured (an errored buffer, or more than 16 waiting)
  likewise passes its spans to the next measured frame.
- Per frame, all ms. GPU-timeline stamps include time the GPU spent on other
  work while a buffer ran (other processes' GPU work time-sliced in, and
  queueing behind earlier buffers), so busy is an **upper bound** on the frame's
  own work.
  - `frameMs` (`gpuFrameMs`): the window, from the earlier of the marker's
    `GPUStartTime` and the frame's first Skia buffer's to the present's
    `GPUEndTime`, but never before the previous measured frame's last GPU end.
    It includes the time the GPU sat idle while the CPU composed the frame
    (Review Focus 3).
  - `busyMs` (`gpuBusyMs`): the union of the GPU spans of the frame's Skia
    buffers and its present buffer, each clipped to start no sooner than the
    window, plus what late spans add. **The frame's own GPU work.** Excludes
    idle between buffers. Clipping matters under backpressure: a buffer's span
    starts when the GPU takes it, so a buffer committed while the previous frame
    still runs reads that frame's work too (a clear-only frame read 22 ms
    unclipped behind a 300-rect frame). Counted once, in the earlier frame.
    A Skia buffer outside any frame (a readback between frames) is counted in
    the next frame. `busyMs` can exceed `frameMs` only when `lateSpans > 0`
    (by at most the late spans' union, which lies before the window); with no
    late spans it is at most `frameMs`. The spans of a frame refused for
    having no window (its present ended before the previous frame's work did)
    count in the next frame's `buffers` only: they end before its window
    opens, so they add nothing to its `busyMs`.
  - `idleGapMs` (`gpuIdleGapMs`): `frameMs` less the in-window busy time: the
    GPU waiting on the CPU.
  - `tailMs`: present `GPUEndTime` − max(window start, CPU time just after
    Skia's final submit). The GPU work left once the CPU was done, plus the
    commit-to-start launch latency; needs no wrapper.
  - `buffers`: the frame's own Skia buffers (1 per frame in every load below);
    `lateSpans`: earlier frames' spans counted here.
- `poll()` returns the last frame's values and `gpuFrames`, every frame measured
  since the previous poll (drained from `ys_host_gpu_frames`), keyed by the
  acquired frame's id. While `yoreSkiaPerformance` profiles, each frame's
  `busyMs` lands on its sample as `gpuMs` (`frameMs` as `gpuSpanMs`).
  `ys_gpu_time_replay` runs the attribution over a scripted arrival order for
  tests (late spans, two frames in flight).
- Checked with a probe (one window, 2048x1440): a clear-only frame read busy
  0.25-1.6 ms; 200 full-surface translucent rects 11.6-11.9 ms; the clear-only
  frame with a 20 ms CPU spin before present read frame 20.5-21.0 ms, **busy
  0.09-0.14 ms**, idle gap 20.4-20.9 ms. Busy follows the GPU work and not the
  CPU's.
- In the confirmation run (final attribution, trace on, one run): every timed
  frame had exactly one Skia buffer (`gpuZeroBufferFrames` 0, `gpuLateSpans` 0
  in all three loads; a frame always flushes at least a clear). The trace's 47
  lines were all frames whose first Skia buffer started before their marker.

**Browser** (`gpu-frame-timer.ts`, `canvas-presentation.ts`,
`browser-skia-desktop.ts`): headless Chrome 156 on this Mac exposes
`EXT_disjoint_timer_query_webgl2` on the cross-origin-isolated page
(`crossOriginIsolated: true`, ANGLE Metal), so no CDP trace was needed. Behind
`localStorage["yore.skia.gpuTimerDebug"]="1"`, each profiled desktop frame's GL
work, from `acquireFrame` to right after `surface.flush()`, is wrapped in a
`TIME_ELAPSED_EXT` query on CanvasKit's own WebGL2 context. Results arrive frames
later and land on the sample as `gpuMs` (`yoreSkiaPerformance.gpu()` keeps them
as they arrive; `yoreSkiaGpuTimer.dump()` counts timed, delivered, disjoint,
skipped and dropped). A true `GPU_DISJOINT_EXT` drops every result in flight.

- Includes: the GPU time of every GL command the page's CanvasKit context
  issued between acquire and the flush, as ANGLE's Metal backend measures it.
  Like the native stamps, it is GPU-timeline time, so other processes' GPU work
  time-sliced in counts: an upper bound on the page's own work.
  ANGLE Metal reports **busy** time: an in-page probe with one draw and a 20 ms
  CPU spin inside the query (with and without a `gl.flush()` before the spin)
  read 1.4 ms; 50 heavy draws read 38-54 ms.
- Excludes: the `present()` 2D copy of the WebGL backing into the visible
  canvas (a full-surface blit in the GPU process), Chrome's compositor (Viz)
  drawing and swapping the page, and every other context. The copy is part of
  what output damage would shrink (the ceiling spike cut it), so the browser's
  GPU case for it is understated until a CDP GPU trace measures the copy.
- `scripts/perf/skia-output-damage-baseline.mjs --gpu` turns the flag on and
  reports `gpu` p50/p95 per load (only that load's frames).

### Numbers

Same app set and loads as "Method", full set with Mail open, fresh profile per
run, on the shared M1 Pro (10 cores; other agents' work running). Two runs each,
p50 / p95 ms. Native: Metal, 1024x720 logical at scale 2 (2048x1440), display
120 Hz. Browser: headless Chrome 156, ANGLE Metal (Apple M1 Pro), 1440x900 CSS,
`rAF` at 60 Hz.

**Native Metal, scale 2** (busy is the GPU cost; frame and idle gap are the
backpressure view; run 1 with `YORE_SKIA_GPU_TIME_TRACE=1`):

| Load | Run | Frames | Interval | Compose (CPU) | GPU busy | GPU frame span | GPU idle gap | GPU tail | `gpuLatencyMs` |
| --- | --- | ---: | --- | --- | --- | --- | --- | --- | --- |
| hover | 1 | 694 | 8.35 / 10.81 | 1.25 / 2.60 | 3.50 / 6.14 | 6.57 / 9.20 | 2.91 / 4.68 | 3.64 / 6.45 | 3.63 / 5.85 |
| hover | 2 | 696 | 8.33 / 10.94 | 1.31 / 2.07 | 3.50 / 5.96 | 6.64 / 9.51 | 3.10 / 3.99 | 3.68 / 6.41 | 3.67 / 6.17 |
| idle | 1 | 698 | 8.34 / 10.43 | 1.17 / 1.35 | 3.67 / 6.61 | 6.48 / 9.44 | 2.75 / 3.04 | 3.81 / 6.75 | 3.81 / 6.52 |
| idle | 2 | 697 | 8.32 / 10.64 | 1.32 / 2.27 | 3.51 / 6.09 | 6.64 / 9.49 | 3.06 / 4.23 | 3.67 / 6.28 | 3.66 / 6.23 |
| drag | 1 | 685 | 8.40 / 12.53 | 1.32 / 3.22 | 3.47 / 6.92 | 6.35 / 13.10 | 2.89 / 6.39 | 3.61 / 7.82 | 3.59 / 5.88 |
| drag | 2 | 681 | 8.39 / 12.40 | 1.40 / 3.26 | 3.37 / 6.86 | 6.39 / 13.26 | 3.07 / 6.55 | 3.52 / 7.75 | 3.51 / 6.18 |
| hover | 3 | 697 | 8.44 / 10.54 | 1.11 / 2.08 | 4.09 / 4.67 | 7.01 / 8.27 | 2.89 / 3.93 | 4.47 / 5.02 | 4.46 / 4.98 |
| idle | 3 | 694 | 8.38 / 10.30 | 1.01 / 2.00 | 4.11 / 4.41 | 6.84 / 7.73 | 2.70 / 3.42 | 4.50 / 4.85 | 4.49 / 4.83 |
| drag | 3 | 690 | 8.44 / 11.30 | 1.13 / 2.77 | 4.04 / 5.26 | 6.77 / 10.34 | 2.88 / 5.24 | 4.40 / 5.69 | 4.39 / 5.62 |

Runs 1-2 used the by-end attribution (see "Which buffers are a frame's"); run
3 is the confirmation run with the final, by-creation attribution, opt-in flag
on and the trace on. With one frame at a time on the GPU the two assign the
same buffer, and run 3 falls within the earlier runs' spread (busy p50 4.0-4.1
against 3.4-4.2 across all four earlier runs; a lower p95). Every frame was
timed (frames = timed frames), with exactly one Skia buffer each (0 frames with
none). The first version's two runs (marker-only window, so
5% of frames read the present buffer alone) gave busy p50 3.4-4.2 and p95
5.0-5.9: the same p50, a lower p95.
Control: the parent commit (`0633bd143`, its `sdd-task4-ffi` library, no
wrapper) in a scratch worktree, same loads: compose 1.27 / 2.78, 1.24 / 2.46,
1.34 / 3.50 and `gpuLatencyMs` 4.35 / 5.05, 4.44 / 5.08, 4.36 / 5.76 (hover,
idle, drag). The wrapper and marker cost nothing measurable.

**Browser, ANGLE Metal** (GPU = the timer query; total = the whole CPU frame
sample):

| dpr | Load | Run | Frames | Compose (CPU) | Total (CPU) | GPU per frame |
| --- | --- | --- | ---: | --- | --- | --- |
| 1 | hover | a | 349 | 1.47 / 3.12 | 2.74 / 5.00 | 2.74 / 3.89 |
| 1 | hover | b | 349 | 1.44 / 2.62 | 2.65 / 4.31 | 2.78 / 3.21 |
| 1 | idle | a | 348 | 1.41 / 1.63 | 2.69 / 3.02 | 2.70 / 3.10 |
| 1 | idle | b | 348 | 1.41 / 2.35 | 2.66 / 3.75 | 2.82 / 3.14 |
| 1 | drag | a | 348 | 2.64 / 3.61 | 4.09 / 5.50 | 3.91 / 4.38 |
| 1 | drag | b | 349 | 2.54 / 2.94 | 3.93 / 4.43 | 3.84 / 4.33 |
| 2 | hover | a | 350 | 1.63 / 2.26 | 3.06 / 3.75 | 4.05 / 5.54 |
| 2 | hover | b | 349 | 1.77 / 3.05 | 3.28 / 5.34 | 4.05 / 5.85 |
| 2 | idle | a | 348 | 1.72 / 2.94 | 3.23 / 5.28 | 4.02 / 5.21 |
| 2 | idle | b | 348 | 1.78 / 2.71 | 3.30 / 4.64 | 4.09 / 7.32 |
| 2 | drag | a | 349 | 3.05 / 3.44 | 4.81 / 5.34 | 5.43 / 6.79 |
| 2 | drag | b | 349 | 3.09 / 3.84 | 4.89 / 6.02 | 5.44 / 6.26 |

All but the load's last frame got a result (347-348 of 348-350); no disjoint
event, no skipped frame. Control without `--gpu` (dpr 1, one run): compose 1.61
/ 3.07, 1.60 / 2.66, 2.87 / 3.64; the query adds no CPU cost above noise.

### What the numbers say

- **The GPU, not the CPU, is the larger half of an idle frame.** Natively an
  idle (Mail-pulse) frame costs 1.2-1.3 ms of CPU compose and 3.5-3.7 ms (p95
  6.1-6.6) of GPU busy time, every 8.3 ms: the GPU is about half busy keeping a desktop whose
  only change is a 6x6 dot. In the browser it is 2.7 ms (dpr 1) and 4.0 ms
  (dpr 2) of GPU per 16.7 ms frame, before the uncounted present copy and Viz.
  So Task 3's idle work is a GPU-time question first.
- **Drag costs about the same GPU as idle natively** (3.4-3.5 ms p50) and
  1.1-1.4 ms more in the browser (3.9 against 2.7 at dpr 1, 5.4 against 4.0 at
  dpr 2).
- **Drag premise for Task 2.** Natively the dragged window re-records on 0.29-0.31
  frames in 1 (`recorded` pictures per frame), not every frame, and drag compose
  is 1.3-1.4 ms p50 here and on the parent commit. The plan's "drag compose
  ~6 ms" is Task 3b's after-run, before Tasks 3c/3d; Task 4's final table
  already reads 1.17 / 2.74. But both scripts send **integer** pointer
  positions (`Math.round`), so at scale 2 (and dpr 1 and 2 in the browser) a
  window moves by whole device pixels and its origin phase never changes:
  these runs neither confirm nor refute the fractional-phase mechanism. They
  show only that an integer-stepped drag re-records on about 3 frames in 10
  for some other reason. Task 2 must drive fractional positions (dpr 1.5, or
  sub-pixel pointer deltas) to test its premise.
- The GPU is not the pacing limit: native frame span (6.4-6.6 ms p50) fits the
  8.3 ms display period, and the idle gap (2.8-3.1 ms) is the CPU's compose
  plus scheduling, during which the GPU waits.
- Not attributed here: which draws take the GPU's 3.4-3.7 ms. Every frame still
  redraws the whole surface (the clear, each reused window raster blitted, each
  reused display-list picture replayed), which is the obvious candidate; output
  damage would cut exactly that.

### Reproduce

```sh
bun scripts/perf/skia-output-damage-native-baseline.ts --library <libyore-skia.dylib> --out native.json
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$(bunx agent-browser --session S get cdp-url)" \
  --url "http://127.0.0.1:5391/?user=Eric&saver=0&welcome=0&renderer=skia" --gpu --label gpu --out browser.json
# dpr 2: bunx agent-browser --session S set viewport 1440 900 2
```

## Drag diagnosis (GPU-drag-idle Task 2)

**Cause: fractional window positions from the elastic grid snap.** Not the
origin formula, not fractional pointer deltas in the perf scripts (they send
whole CSS pixels), and nothing in the window's chrome or content.

### The instrument

With `yore.skia.paintTraceDebug` on, every window paint in
`yoreSkiaPaint.frames()` now carries `geometry`: the window's `left`/`top`,
the device `scale`, the raster `origin` this frame computed, its device-pixel
`phase` (`frac((left − 16) × scale)` per axis) and `changed`, the picture
inputs that differ from the previous frame's (`sdk/platform/renderer/skia-paint-trace.ts`,
`PaintTraceGeometry`). Both perf scripts, with `--paint-trace`, add `moving`
to each load: for every window root whose position changed, a tally of
outcome × changed inputs (the browser script also keeps every row). Two new
script flags drive the cases the old runs could not: `--fractional` (the
sweeps' pointer positions unrounded) and `--no-snap` (`yore.desktop.snap`
= `0`).

### What the trace shows

Browser, ANGLE Metal (M1 Pro), HeadlessChrome 156, 10 cores, 1440x900 CSS,
full set with Mail open, drag load, the dragged Filer window (`#3444`), 240
traced frames, parent commit 52900fb17 (`--paint-trace`, so compose here is
inflated by the trace's stack captures; compare rows with each other):

| Run | dpr | Pointer | Snap | Filer outcomes (240 frames) | Compose p50 |
| --- | --- | --- | --- | --- | --- |
| default | 1 | whole CSS px | on | reused 64, recorded 79, direct:misses 97 | 2.73 |
| default | 2 | whole CSS px | on | reused 68, recorded 72, direct:misses 100 | 3.13 |
| control | 1 | whole CSS px | **off** | **reused 240** | **1.53** |
| fractional | 1 | unrounded | off | reused 48, recorded 14, direct:misses 178 | 2.97 |

Consecutive drag rows at dpr 1 (snap on):

```
recorded       left 160    top 223.2  origin -16,-16.2    phase 0,0.2     changed origin,width,height
recorded       left 151.8  top 223.2  origin -16.8,-16.2  phase 0.8,0.2   changed origin,width
direct:misses  left 148.2  top 221.8  origin -16.2,-16.8  phase 0.2,0.8   changed origin
recorded       left 140.2  top 221.8  (inputs equal; the picture was stale after a direct frame)
```

The positions land on the 10 px cell ± {0, 0.2, 0.8, 1.8, 3.2}: exactly
`snapWithElastic`'s quadratic offset, `distance × |distance| / 5`
(`sdk/platform/renderer/window-frame-math.ts`). The pointer moved by whole
pixels; the window did not. At dpr 2 the same offsets are 0.4, 1.6, 3.6 and
6.4 device px, so the phase cycles 0 / 0.4 / 0.6 the same way. Each new
phase changes the raster's `origin` (and often its floor/ceil `width` or
`height` by a pixel): the raster cannot be reused without resampling it
between pixels, so `paintCached` records it again, and after three misses in
a row paints it `direct` until the drag pauses. With snap off and whole-pixel
pointer deltas the same drag reuses its raster on all 240 frames; with
fractional pointer deltas (a trackpad, or a scale that is not an integer)
the phase changes again even with snap off.

Native Metal (M1 Pro, scale 2, 1024x720 logical, 120 Hz display, 60 Hz
pointer), same commit, `--paint-trace`: the dragged Filer (`#3314`) was
`reused` 203 and `recorded` 37 of 240 frames, every record `changed: origin`
(± `width`/`height`). Half the native frames have no pointer move (120 Hz
frames, 60 Hz input), and natively a record is cheap enough that it rarely
hits three misses in a row: the "3 frames in 10" of Task 1 is the same
elastic offset.

**A second, smaller cause, in the origin comparison itself.** The raster's
key was its window-relative `origin` compared exactly. A window moved by
whole device pixels keeps that origin mathematically, but recomputed as
`floor((left − 16) × scale) / scale − left` in floating point it drifts: at
fractional positions or a non-integer scale, 960 of 8,000 whole-device-pixel
moves (scales 1, 1.25, 1.5, 2) read a different origin, and at scale 1.5
with positions on the device grid, 142 moves in 1,000. Each one recorded the
raster again for nothing. It did not show in the runs above (dpr 1 and 2,
whole positions after the release snap) but it is what a device-grid drag at
dpr 1.5 hits on one step in seven.

### What a re-record costs

From the table above: compose p50 2.73 ms (dpr 1) and 3.13 ms (dpr 2) with
the elastic offset, 1.53 ms with every frame reused, in the same build and
trace mode: about 1.2-1.5 ms of CPU per drag frame is the dragged window's
record or direct paint. On the GPU (below, no trace) the drag cost 1.0-1.2 ms
(dpr 1) and 1.3-1.6 ms (dpr 2) more than idle, and that difference is gone
once the window reuses its raster: the extra GPU time of a drag was rendering
the Filer window again (an offscreen raster at the device scale, then its
blit; or its whole tree directly), not the blit of a moved raster.

### The fix

Two generic changes; no app, window or title is detected anywhere.

1. **Window-system policy: a dragged window lands on whole device pixels.**
   `windowDragPosition` (`sdk/platform/renderer/window-frame-math.ts`, the
   drag policy both the DOM and the Skia frame renderers call) takes the
   device scale and rounds its answer, after the elastic ease and the clamp,
   with `toDevicePixel(v, scale) = round(v × scale) / scale`. This is the
   window system's geometry policy, alongside "Desktop is a 10px cell grid":
   mid-drag positions are now device-pixel exact, the elastic offset moves
   in whole device pixels (at most half a device pixel from the old curve),
   and the release snap is unchanged. Skia passes `tree.target.scale`; the
   DOM frame renderer passes its document's `devicePixelRatio`. The painter
   does no rounding of its own. A side effect at dpr 1: the window painted
   directly mid-drag is no longer drawn between pixels (blurred).
2. **Renderer: the raster's key tolerates floating-point drift, nothing
   more.** `paintCached` keys a window raster by its window-relative origin
   in device pixels, quantized to 2^-20 px (`PLACEMENT_STEPS`), and snaps a
   device coordinate within 1e-6 px of a whole pixel before the bounds'
   `floor`/`ceil` (`nearDevicePixel`). When the key matches, the raster is
   drawn and repainted at the exact origin it was recorded at
   (`#pictureOriginKey`). A real phase change (any offset of 2^-20 px or
   more) still records again: a raster is never drawn between pixels.

### Tests

TDD, CPU CanvasKit, `fonts/gf-22.woff2`:

- `window-frame-math.test.ts`, `a dragged window lands on whole device
  pixels` and `the clamp's answer lands on the device grid as well`: RED on
  the parent (11.8 not 12, 100.2 not 100, 120.3 not 120.5), GREEN after (1).
- `skia-window-drag-raster.test.ts`:
  - `moving a window by whole device pixels reuses its raster` (scales 1,
    1.25, 1.5, 2; starts 10, 17.3, 40/3; 16 moves each; the moved raster is
    byte-identical to one recorded in place): RED on the parent and after (1)
    alone (`recorded` on the floating-point misses), GREEN after (2).
  - `a window moved while its content changes repaints only the content
    damage` (whole-device-pixel moves plus a swatch colour change, scales 1,
    1.5, 2): RED before (2) (`recorded` instead of `repainted`), GREEN after.
  - `drag at dpr 1.5 stays pixel-identical to direct painting` (a real
    pointer drag through `renderer.pointer`, fractional deltas, snap on and
    off): RED on the parent (positions 0.25 device px off the grid), RED
    after (1) alone (`recorded`/`direct:misses` from the drift), GREEN after
    both: every drag frame `reused`, each sampled frame byte-identical to a
    fresh record and within 3 code values of direct painting (the RGBA8
    premultiplication bound the existing raster tests use).
- `skia-window-drag.test.ts`, `frame drag samples live clamp/grid policy`:
  its elastic `top` expectation changes from `toBeCloseTo(11.8)` to `12`
  (the new policy at scale 1).

### Numbers, before and after

Before = the parent commit 52900fb17 in a scratch worktree on a second Vite
port, after = this commit, runs interleaved (before, after, before, after),
no trace or verify flags, full set with Mail open, fresh agent-browser
profile per run, the same shared M1 Pro (10 cores) with other agents running.

**Browser, ANGLE Metal, HeadlessChrome 156, 1440x900 CSS, drag load**
(compose = CPU, GPU = the timer query; p50 / p95 ms; idle beside it as the
floor):

| dpr | Run | Compose before | Compose after | GPU before | GPU after | GPU idle before / after |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | a | 2.72 / 3.12 | 1.42 / 2.33 | 4.01 / 4.71 | 2.82 / 3.88 | 2.89 / 2.80 |
| 1 | b | 2.79 / 3.87 | 1.36 / 2.35 | 3.79 / 4.35 | 2.76 / 3.10 | 2.78 / 2.77 |
| 2 | a | 3.03 / 3.51 | 1.59 / 1.91 | 5.62 / 6.59 | 4.03 / 4.46 | 4.48 / 4.13 |
| 2 | b | 3.01 / 4.17 | 1.63 / 2.69 | 5.75 / 7.34 | 5.11 / 6.42 | 5.97 / 4.09 |
| 2 | d | 2.75 / 3.09 | 1.54 / 1.77 | 5.38 / 5.75 | 3.95 / 4.20 | 4.05 / 3.87 |
| 2 | e | 2.65 / 3.65 | 1.60 / 2.25 | 5.21 / 5.60 | 4.01 / 4.18 | 3.80 / 3.94 |

Every run's interval stayed 16.67 / 16.67 (display-paced at 60 Hz). Drag
compose now equals idle compose (1.4-1.6 ms), and drag GPU equals idle GPU
(2.8 at dpr 1, 3.9-4.0 at dpr 2 in the quiet runs): the 1.0-1.6 ms the drag
used to add on the GPU was the Filer window being rendered again. Run b at
dpr 2 was taken while the GPU was busy elsewhere (its before idle read 5.97);
a third pair (c) read 10-20 ms GPU on both trees from outside load and is
left out.

**Native Metal, M1 Pro, scale 2 (2048x1440), 120 Hz, drag load** (FFI
`sdd-gpu1-ffi`, the same library before and after: the change is TypeScript
only):

| Run | Interval | Compose | GPU busy | Recorded pictures / frame |
| --- | --- | --- | --- | --- |
| before a | 8.35 / 11.06 | 1.28 / 3.08 | 3.42 / 6.55 | 0.28 |
| before b | 8.29 / 11.47 | 1.21 / 2.92 | 4.03 / 5.21 | 0.28 |
| after a | 8.37 / 11.57 | 1.23 / 2.72 | 4.01 / 5.07 | 0.02 |
| after b | 8.19 / 10.62 | 1.22 / 2.42 | 4.33 / 5.57 | 0.01 |

Natively the re-records stop (0.28 to 0.01-0.02 per frame; the traced run
shows the Filer `reused` on 240 of 240 frames, and the same with
`--fractional`), compose p95 falls by 0.3-0.6 ms, and the p50s and GPU busy
do not move beyond the run-to-run spread (busy 3.4-4.3 before and after,
idle alike): a native record of this window was already cheap, and at 60 Hz
input half the 120 Hz frames had no move to record for. "After a" also
painted 0.27 pictures per frame `direct` during the drag, which "after b",
the traced, verified and fractional runs did not show; it was not traced and
is not attributed.

**Fractional pointer deltas.** At dpr 1.5 with `--fractional` the Filer went
from `direct:misses` 183-194, `recorded` 7-10, `reused` 39-47 (parent) to
`reused` 240 of 240 (after), and the traced browser and native runs at dpr
1, 2 and native `--fractional` are all `reused` 240 of 240.

### Verification

- Browser `--damage-verify --paint-trace`: dpr 1, 1,044 checks over the three
  loads, 0 differing; dpr 2, 656 checks, 0 differing. At dpr 1.5
  (`--fractional`) 1 check of ~800 differs in both trees: window `#1873`
  (480x360 at 150,110), `DIFFERS from a full paint after repainting 1
  rect(s), 152794 px² (max delta 162, difference bbox 745,53–746,528)`, a
  two-pixel column at the window's right edge, the same line on the parent
  commit (control run) and after. It is a pre-existing damage-repaint edge at
  a fractional scale, not this change; it is not fixed here.
- Native `--damage-verify`: 917 checks, 0 differing. Native `--pixel-check`
  (cached vs direct, after the loads): 0 pixels differ.

### Left alone

- `#moveFrame`'s eased window motion (an animated move) still passes
  fractional positions every frame; it was not measured here.
- Resizing re-records by nature (the size changes); `windowResizeGeometry`
  is unchanged.

### Reproduce

```sh
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$(bunx agent-browser --session S get cdp-url)" \
  --url "http://127.0.0.1:5391/?user=Eric&saver=0&welcome=0&renderer=skia" --paint-trace [--fractional] [--no-snap]
bun scripts/perf/skia-output-damage-native-baseline.ts --library <libyore-skia.dylib> --paint-trace [--fractional] [--no-snap]
# dpr 1.5: --args "--no-sandbox,--force-device-scale-factor=1.5" and set viewport 1440 900 1.5
```

## Idle redraw (GPU-drag-idle Task 3)

Every frame an idle desktop draws, by cause; what each costs; and whether the
no-Mail count that rose from 16 to 27 frames in 5.8 s (frame-cost Task 4) is a
regression from #2224/#2228. **Result: no regression, nothing fixed.** Every
traced idle frame carries a cause, except the first frame of each traced
load (`(no cause)`, below); the one pacing source with Mail open is the
attention dot's animate chain, shown by throttling that chain (see "What
paces the Mail-open frames"). Every idle frame shows a real change; the
remaining cost is real animation drawn at the display rate, so the pacing
options are listed below for a decision rather than changed.

### Runs

| Run | Renderer | dpr | Cores | Surface |
| --- | --- | --- | --- | --- |
| Browser | ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro), HeadlessChrome 156 | 1 and 2 | 10 | 1440x900 CSS |
| Native | Apple M1 Pro (Metal), Skia Ganesh, SDL3 window, FFI from this tree | 2 | 10 | 1024x720 logical, 2048x1440 px, 120 Hz |

Same app set as the baseline; a fresh agent-browser profile per browser run;
Vite dev server; idle load 30 s (`--idle-ms 30000`), after a 5 s hover load
unless the row says idle only. "Reference" is `fb0d7ddb0^` (`f8ac9191a`, the
commit before #2224) in a scratch worktree on a second Vite port, driven by
this tree's script (the reference has no paint trace, so its frames are
attributed by the bus-event counter and their timing, below). Desktop online
(YoreNet auto-connects over the real relays; `networkState` read `online`
at the start and end of every load). One shared M1 Pro with other agents.

New script options (both perf scripts): `--loads`, `--idle-ms`; with
`--paint-trace` a `frameCauses` tally per load (each frame once per cause
kind, and per 5 s; every traced frame of the load, not just the in-page
240-frame ring); `trayFlashes` on every load (the `yore.network.activity` and
`yore.sharing.request` bus events with times, and YoreNet's state), which the
browser script also uses to split frames into `flash` / `other` without a
trace; `--flash-ms N`, a stimulus that emits `yore.network.activity` every N
ms during idle; and (browser) `--local key=value` for localStorage keys.

### Every idle frame, by cause

**No Mail.** Two causes, nothing else:

1. **The Clock app, 2 frames a second.** The face's worker canvas commits
   (`command:canvas-surface root=1950` + `target.invalidate` from
   `acceptWorkerCanvasFrame`; the window `recorded changed: paint`), and
   50–65 ms later its seconds text changes (`apply root=1950
   content#1964{text,styledText}`; `repainted 1 damage rect(s)`). Two ticks
   from two sources, so two frames. Over 30.8 s idle, browser dpr 1, traced:
   62 frames, 31 of each; native the same (62 in 30.8 s,
   `command:canvas-surface root=1820` / `apply root=1820 content#1834`, 31
   each). 10.1 frames per 5 s on both hosts.

   ```
   354 23510 ['target.invalidate', 'target.invalidate', 'command:canvas-surface root=1950'] ['1950 recorded changed: paint']
   355 23577 ['apply root=1950 content#1964{text,styledText} semantics#1964{accessKey}'] ['1950 repainted 1 damage rect(s)']
   ```

2. **The YoreNet tray icon's traffic flash, 15 frames each (28 native).**
   This is the `animate:tree#505:motion` / `paint#539{brightness}` frames
   frame-cost Task 3c saw with Mail skipped. `#539` is the YoreNet tray
   glyph: `fabric.ts`'s `noteActivity()` emits `yore.network.activity`
   (throttled to 10 a second) whenever YoreNet data moves while online;
   `shell/tray/yorenet.ts` turns each into `flashActivity`, and
   `tray-instance.ts`'s `pulse()` runs a 220 ms `brightness` motion (1.8 to 1)
   on the glyph. Each flash is one `apply` with `{motion,brightness}`, 13
   `animate:tree#505:motion` frames at 16.67 ms, and the frame where the
   motion has ended (the taskbar records its picture again). The taskbar
   paints `direct:motion #539 box [brightness]` during the pulse:

   ```
   477 38962 ['apply root=505 paint#539{motion,brightness}'] ['505 direct:motion #539 box [brightness]']
   478 38978 ['animate:tree#505:motion', 'apply root=505 paint#539{brightness}'] ['505 direct:motion #539 box [brightness]']
   479 38995 ['animate:tree#505:motion'] ['505 direct:motion #539 box [brightness]']
   … 11 more at 16.67 ms …
   491 39196 ['animate:tree#505:motion'] ['505 recorded first record']
   ```

   The stimulus confirms it: `--flash-ms 2500` over 30.8 s gave 12 emits and
   12 such runs (traced: 167 `animate:tree#505:motion` frames + 12 apply-only
   = 179 frames, 14.9 per flash). Native at 120 Hz: 11 emits, 48.2 motion
   frames per 5 s (about 27 per flash plus its apply). Real traffic is
   sporadic: 0 flashes in each of four 30 s idle loads, 2 in a 10 s one, 4
   in a 30 s Mail run, one in Task 4's 5.8 s load; it comes from the other
   peers on the relays, so it depends on who is online.

**With Mail.** Every traced frame but the first (browser 1,847 of 1,848 in
30.8 s; native 3,682 of 3,683) has `animate:tree#505:painter` (native
`#387`): the unread dot's
1400 ms `attention` loop (opacity 1 → 0.6 → 1, scale 1 → 1.3 → 1, eased). The
taskbar reuses its picture and repaints only the animating extent
(`reused`, `animating extents: 1`, 240 of 240 traced frames). The clock frames
above ride along. Browser 300 frames per 5 s (60 Hz), native 598 (120 Hz).

### 27 against 16, and the regression check

Task 4's 27 frames in 5.8 s = 11.6 clock frames (2 a second) + one traffic
flash (15). The baseline's 16 had no flash, and its clock rate was higher.
Measured on the reference (`fb0d7ddb0^`) the same way, interleaved:

| Browser dpr 1, no Mail | Tree | Idle frames per 5 s, no flash (30.8 s loads) | Frames per flash (`--flash-ms 2500`, 12 flashes) | Other frames per 5 s in the flash run |
| --- | --- | --- | --- | --- |
| | this tree | 10.06, 10.06 | 14.9 | 9.1 |
| | reference | 15.09, 14.44 | 15.1 | 13.6 |

On the reference the clock draws about 3 frames a second: the face, the Clock
app's text, and the taskbar clock's unchanged once-a-second re-send, which
#2228 ("a batch that changes nothing draws no frame") removed. A flash costs
the same frames on both. With Mail both trees draw every display frame
(1,848 in 30.8 s each); per frame this tree costs less CPU (total p50 2.66 ms
against 3.50, compose 1.43 against 2.35). **Not a regression:** this tree
draws a third fewer frames than the reference on an idle desktop, and the
count of 27 was a flash landing in the window.

### What an idle frame costs

Per frame, p50 / p95 ms. Browser CPU = the whole frame sample (`duration`);
browser GPU = the CanvasKit context's TIME_ELAPSED from acquire to the surface
flush (excludes the `present()` 2D copy into the visible canvas and Chrome's
compositor; the timer timed all 1,848 Mail frames and had delivered 1,847
when read (1 pending), 0 skipped or disjoint, and the profiler's GPU list
keeps the last 887, so the Mail p50s are
over the load's last 887 frames). Native CPU = compose; GPU busy =
Skia's command buffers plus the present buffer (`YORE_SKIA_GPU_TIME=1`; the
GPU's own timeline, so an upper bound when other processes share the GPU).

| Host | Load | Frames per 5 s | CPU | GPU |
| --- | --- | ---: | --- | --- |
| Browser dpr 1 | Mail (attention dot), idle only | 300 | 2.66 / 3.41 (compose 1.43 / 1.89, present 0.13) | 2.74 / 2.92 |
| Browser dpr 2 | Mail (attention dot), idle only | 300 | 2.81 / 3.72 (compose 1.53 / 2.38) | 4.00 / 4.23 |
| Browser dpr 1 | no Mail, a flash frame | 15 per flash | 4.07 (compose 2.28) | 2.57 |
| Browser dpr 1 | no Mail, a clock frame | 10.1 | 3.16 (compose 2.11) | 2.69 |
| Native, scale 2 | Mail (attention dot), 4 runs | 598 | compose 0.91–1.04 / 1.11–1.19 | busy 3.95–4.12 / 4.17–4.30 (span 6.7) |
| Native, scale 2 | no Mail (clock) | 10.1 | compose 2.81 / 3.41 | busy 3.46 / 3.91 |
| Native, scale 2 | no Mail, flash run | 59.7 | compose 2.17 / 3.22 | busy 3.76 / 3.85 |

So the attention dot costs, per second: browser dpr 1 about 160 ms of main
thread and 164 ms of GPU (dpr 2: 169 and 240); native about 120 ms of compose
and 480 ms of GPU busy (the GPU 48% busy at 120 Hz for a 6x6 dot). Every
frame is still a full recomposite (clear, blit every reused picture, and in
the browser a full-surface copy), which is what the output-damage plan
targets; pacing and output damage multiply.

### What paces the Mail-open frames

The first version of this section reported a scratch throttle that slowed a
Mail-only desktop but not the full set, and left the full set's pacing
unexplained. Instrumented, that was a bug in the scratch patch, not a second
pacing source.

The scratch patch (not committed; `skia-desktop-environment.ts`): when a
frame ends with only an animating tree to ask for another
(`!invalidated && animate`), arm `setTimeout(delay)` and call `schedule()`
from it instead of at once (`yore.skia.scratchAnimateDelay`, ms); counters
and an event log in `globalThis.__scratch` for every `schedule()` request
(by caller: `invalidate`, the end of a frame, the throttle), every skip
(already pending, drawing) and every arm and fire, plus a
`scratch:throttle-armed` frame cause. The script ran it with `--dump
__scratch` and `--raf-tally` (every `requestAnimationFrame` request in the
page by caller stack, with the gaps between them).

- **First version, full set, Mail, 20 ms delay, 10.8 s:** the throttle
  armed 649 times and fired 650; 647 frames were requested by it and 2 by
  `invalidate`; the page's only `requestAnimationFrame` caller was the
  desktop's `schedule()` (650 requests); yet frames came every 16.67 ms
  (650 of 650). The event log shows why: armed at 24281.0, fired at 24286.2
  (5 ms, not 20). Each frame armed a new timer whether or not one was
  pending, so a frame drawn for another reason (the Clock app's
  invalidations) started a second timer chain, and two chains 20 ms long
  fill every display frame. In the Mail-only session nothing else drew, so
  there was one chain and the delay showed.
- **Fixed (one armed timer at most), same run:** 337 frames in 10.8 s,
  intervals 33.33 ms on 313 and 16.67 ms on 24 (the Clock app's frames
  between throttled ones); 325 arms and fires (30 a second); 13 frames from
  `invalidate`; 12 frames where a timer was already armed; the only
  `requestAnimationFrame` caller was still `schedule()`. Every frame's
  causes, with stacks: 335 `animate:tree#505:painter` and 323
  `scratch:throttle-armed` (both raised from `profileSkiaFrame <-
  dom-ui-scheduler.ts:47 <- :28`, the end of the previous frame), 11 each of
  the clock's `target.invalidate` (from `acceptWorkerCanvasFrame` and
  `MountedRoot.command`), `command:canvas-surface root=1950` and `apply
  root=1950 content#1964`; 0 dropped causes; 0 raised `during` a frame.
- **`(no cause)`: one frame per traced load, always the load's first** (the
  Mail runs; 0 in the 30 s no-Mail run). The perf script calls
  `yoreSkiaPaint.reset()` at the load's start, which clears the causes
  already raised for the next frame, so that frame has none. A harness
  artifact, not an unattributed frame.

So with Mail open the dot's animate chain is the only thing that paces the
desktop, and throttling it does slow the full set. The same patch gave the
measured rows of the options table (browser dpr 1, 30.8 s idle, full set
with Mail; native scale 2, 30.8 s):

| Delay (rate) | Browser frames / 5 s | Browser CPU / GPU per frame | Native frames / 5 s | Native compose / GPU busy per frame |
| --- | ---: | --- | ---: | --- |
| none (display rate) | 300 | 2.66 / 2.74 | 598 | 1.00 / 3.96 |
| 20 ms browser, 25 ms native (about 30 Hz) | 157 | 2.64 / 2.69 | 170 | 1.11 / 3.73 |
| 55 ms browser, 58 ms native (about 15 Hz) | 84 | 2.77 / 2.71 | 87 | 1.13 / 3.77 |

A frame costs about the same at the lower rates, so the projected rows
below use the display-rate per-frame cost.

### Nothing fixed: why

Every idle frame above draws a real change. The clock's two frames show two
values (the face, then the text); the flash frames are a 220 ms tween; the
last flash frame draws the final value; the attention dot's opacity and scale
move every frame. The one candidate for a frame that changes nothing is the
eased loop near its turning points: sampling the curve, 7% of 60 Hz frames
(59 of 839 over 14 s) and 13% of 120 Hz frames keep the same 8-bit alpha and
move the dot by under 1/64 px. That is not a pixel proof (antialiasing and
the dot's blur can still change), so it is listed as an option, not fixed.

Left alone, measured above: the taskbar paints `direct:motion` for a flash's
13 frames and records its picture again after it (compose 2.28 against 2.11 for
a clock frame); the Clock window records its whole raster each face commit
(`recorded changed: paint`) rather than repainting the face's rect.

### Pacing options (a product decision; not changed)

**Measured** rows: as is, the 30 Hz and 15 Hz caps (the scratch throttle
above, each a 30.8 s run on both hosts), and static (no Mail = no dot).
**Projected** rows (savings columns marked so): frames per 5 s from the
animation's own arithmetic times the measured per-frame cost (attention-dot
rows: browser dpr 1 2.66 ms CPU + 2.74 ms GPU, native 1.0 ms compose + 3.96 ms
GPU busy; clock and flash rows: their own frames' costs). Native GPU in a
projected row is upper-bound busy × frame-count arithmetic, not validated by
a run. Dot rows count the dot's frames; the Clock app's 10 per
5 s come on top of the slower rows (at the display rate they coincide with
dot frames).

| Option | Browser frames / 5 s | Native frames / 5 s | Browser saved per s, CPU / GPU | Native saved per s, compose / GPU busy | Trade |
| --- | ---: | ---: | --- | --- | --- |
| As is: the attention loop at the display rate (measured) | 300 | 598 | — | — | smoothest |
| Animate-only frames held to about 30 Hz (measured) | 157 | 170 | 77 / 80 ms | 82 / 347 ms | slightly steppier dot; generic for every animating tree |
| Held to about 15 Hz (measured) | 84 | 87 | 113 / 119 ms | 100 / 407 ms | visibly stepped tween |
| Two-state blink, no tween, toggle every 700 ms (projected) | 7 | 7 | 156 / 160 ms | 118 / 468 ms | a blink, not a pulse |
| Pulse three loops (4.2 s) after new mail, then a steady dot (projected) | 0 after 4.2 s | 0 after 4.2 s | as static, once settled | as static, once settled | attention fades |
| Static dot (measured: no-Mail idle) | 0 | 0 | about 155 / 160 ms | about 118 / 466 ms | no motion |
| Skip frames whose sampled values do not change, 8-bit alpha and 1/64 px (projected) | about 279 | about 520 | 11 / 12 ms | 16 / 62 ms | no visible change; small |
| Clock face and seconds text on one tick, app change (projected) | −5 (clock 10 → 5) | −5 | 3 / 3 ms | 3 / 3 ms | none visible |
| YoreNet flash as a step, 2 frames, no 220 ms tween (projected) | 15 → 2 per flash | 28 → 2 per flash | per flash: 53 / 34 ms | per flash: 56 / 98 ms | flash without the fade |

The measured caps throttle the whole desktop's animate-only frames (a
window effect or another animating tree would slow too), which is a
desktop-wide pacing policy, not a change to the dot. The scratch patch is
not committed.

The flash and clock rows are small and occasional; the attention dot is the
only idle cost that runs continuously, and only while Mail has unread mail.

### Reproduce

```sh
# browser (start the dev server; a fresh agent-browser session per run)
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$(bunx agent-browser --session S get cdp-url)" \
  --url "http://127.0.0.1:5391/?user=Eric&saver=0&welcome=0&renderer=skia" \
  --skip mail --loads hover,idle --idle-ms 30000 --paint-trace [--flash-ms 2500] [--gpu]
# with Mail: drop --skip mail; dpr 2 as in "GPU time"
bun scripts/perf/skia-output-damage-native-baseline.ts --library <libyore-skia.dylib> \
  --loads hover,idle --idle-ms 30000 --paint-trace [--skip mail] [--flash-ms 2500]
# pacing: apply the scratch throttle (described above), then add
#   --local yore.skia.scratchAnimateDelay=20 (browser: --dump __scratch --raf-tally)
```

## Output damage Task 8: the browser presents only damaged regions

### What changed

- `createCanvasPresentation(...).present(damage?)` copies only the damaged
  device rects from the WebGL (or software) backing into the visible canvas:
  `clearRect(r)` then `drawImage(backing, r, r)` for each rect. No argument,
  `FULL_DAMAGE`, the first present of a presentation, a backing whose size
  differs from the visible canvas, or a visible canvas whose 2D pixels the
  browser dropped (`contextlost`/`contextrestored`) copies everything.
- `bufferAge()` is 0 until the first present and 1 after. A re-created
  presentation (resize, DPR change, WebGL context restore) starts at 0, and a
  2D context restore sets it back to 0 and asks for a frame.
- `acquireFrame` reports that age and forwards `present(damage)`. The second
  `surface.flush()` is gone: the renderer flushes once with the damage's
  bounds, and the environment flushes the whole surface after the desktop
  cube paints. The GPU timer query ends at the top of `present()` (after
  that flush, before the 2D copy); a frame released without a present ends it
  unkept.
- `syncEditing()` and the cursor re-read moved from `present()` to the
  environment's `postDraw`, which runs on frames with empty damage too. The
  paint listeners (the first-paint preload and desktop capture's `onChanged`)
  stay in `present()`: they mean "pixels changed".
- The kill switch's native read is a bound seam
  (`bindOutputDamageSwitch`, bound by `scripts/native/desktop.ts` to
  `YORE_SKIA_OUTPUT_DAMAGE=0`); shared code no longer reads `process.env`.

### Correctness

**Oracle** (`yore.skia.outputDamageVerify`, every clipped frame compared with
a full compose), a scratch driver on the full app set without Wrench: hover a
list and a toolbar, drag Calc, close Glyphs, minimize Tasks (genie), dark
then light theme, resize the viewport to 1200x800 and back, hover again.
Headless Chrome 156, ANGLE Metal (M1 Pro), 1440x900 CSS.

| Backing | Frames | Partial | Full | Age-0 frames | `[skia-output-damage]` mismatches |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPU, dpr 1 | 1655 | 1305 | 350 | 5 (boot, 2 themes, 2 resizes) | 0 |
| GPU, dpr 1.5 (`--force-device-scale-factor=1.5`), run 1 | 1095 | 749 | 346 | 5 | 1 (boot) |
| GPU, dpr 1.5, run 2 | 1076 | 730 | 346 | 5 | 1 (boot) |
| GPU, dpr 2 | 891 | 534 | 357 | 5 | 0 |
| Software fallback (`--disable-3d-apis`), run 1 | 326 | 147 | 177 | 1 | 132 |
| Software fallback, run 2 | 327 | 159 | 165 | 1 | 129 |

The full frames are the window opens, the close and genie effects (the
effects present full while they run), the age-0 frames and every frame the
oracle corrected (a mismatch presents full). On the software backing the
tally stops after the genie minimize: from there the desktop draws no frame
at all (below, "Software fallback and the genie"). The `--damage-verify`
baseline script run (hover / idle / drag, dpr 1, every frame verified): every
verified frame partial and matching (248 / 169 / 154; that run predates the
per-load filter, so the counts include frames from just before each load), 0
mismatches, 0 `[skia-damage]` differences.

That first oracle composed into a separate Premul scratch surface. It
reached each root through the same `#paintShaded` → `tree.blit` as the frame
(not a live paint), but on its own surface; why that read 2-4 levels apart
from the frame's compose on the CPU raster is not established. On software:
129 mismatches with max delta 2 (78), 3 (42) or 4 (9) in run 2; 94 inside
the damage, 35 outside. The present check below (the page's visible canvas
against a full frame drawn by the real compose, kill switch) read 0 differing
pixels on the software backing, so the output was right and the oracle was
not like-with-like.

**Oracle, like-with-like (fix round 1).** The oracle now reads the clipped
frame, composes the whole frame onto the surface through the frame's own
compose path (`compose(FULL_DAMAGE)`, mask atlases untouched, clocks pinned),
reads it again and compares; on a difference the surface already holds the
full frame. Same driver; on software the genie step is skipped (see below), so
the theme and resize steps are counted.

| Backing | Frames | Partial | Full | Age-0 frames | Mismatches |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPU, dpr 1 | 1562 | 1212 | 350 | 5 | 0 |
| GPU, dpr 1.5 | 1048 | 677 | 371 | 5 | 2 (boot) |
| GPU, dpr 2 | 857 | 504 | 353 | 5 | 0 |
| Software, no genie | 294 | 228 | 64 | 5 (boot, 2 themes, 2 resizes) | 0 |

- **dpr 1.5: a real difference at boot, found and fixed (fix round 2).**
  Both mismatches were single-rect damage under one `clipRect`: the taskbar
  band `{0,1304,2160,1350}` read `rect {0,1306,2160,1325}` (delta 9), a toast
  rect `{1862,1112,2152,1294}` read `rect {1862,1114,2152,1292}` (delta 8).
  Two full composes in one frame agree, so it was not the clock.
  - *Instrument.* `yore.skia.outputDamageVerifyDetail="1"` (with verify): on
    a mismatch the oracle composes the shown roots one by one, in full and
    under the frame's clip, and logs the first root whose blit differs inside
    the clip, with its blit plan, device placement, paint and children; the
    crops go to `globalThis.yoreOutputDamageCrops`. In every reproducing boot
    (5 of 7) it named root 31, the boot curtain: a full-screen `box`, plan
    `list` (a replayed picture) at device (0, 0), whose child paints the 2 px
    scanlines (`repeatingLinearGradient(0, …)`, a hard stop at 1 px). The
    crops showed only every third device row differing (1306, 1309, …,
    1324): the scanline rows, drawn in the other colour.
  - *Cause.* At scale 1.5 a hard stop at an odd CSS px lands exactly on a
    device pixel centre (1 px is 1.5 device px), so the shader's sample is a
    tie, and which side wins depends on float rounding that changes when a
    scissor clip crops the draw. A standalone CanvasKit WebGL repro (that
    gradient over 1440x900 at scale 1.5, full against `clipRect`) gave
    exactly the desktop's counts: clip top 1304 → 15120 px, 1112 → 17400
    px, delta 14; clip top 1200 or 1305 → 0. That is also why a clip path
    whose bounds started at 1200 had matched.
  - *Fix.* `linearGeometry` moves a gradient that has a hard stop 1/64 CSS
    px along its line, so no hard edge ties with a pixel centre at common
    scales (a unit test walks 900 periods at scales 1-3); soft gradients keep
    their exact line. The repro then reads 0 for every clip. Oracle at dpr
    1.5 afterwards: 0 mismatches in 5 of 5 boots, and 0 in 5 more with the
    cheap clips below.
- **Software fallback and the genie (pre-existing, not Task 8).** On the
  software backing a genie minimize throws `Uncaught Error: effect meshes
  require a GPU surface` on every frame and the desktop stops drawing (the
  window never minimizes, a theme switch never paints). Reproduced on the
  parent commit 7e51b69ab and on origin/main 5b6c4e0cb, with the kill switch
  too. The seam to look at is `canvasKitEffectMeshBackend(kit, () => …
  presentation?.gpu === true)` in `browser-skia-desktop.ts`.

**Present check** (new `--present-verify` in the baseline script): the
pointer sweeps the Filer tree with partial frames, hovers one row and then
another, and the visible canvas is read; a 6x6 mark is painted on it, the kill
switch goes on and the pointer leaves the row and comes back, so the same
state is drawn in full; the canvas is read again. App set without Mail, Clock
and Text (each changes pixels on its own).

| Backing | Hover load's age-1 frames (same run) | Differing pixels | Mark gone (a full frame ran) |
| --- | ---: | ---: | --- |
| GPU, dpr 1 | 31 | 0 | yes |
| GPU, dpr 1.5 | 31 | 0 | yes |
| GPU, dpr 2 | 31 | 0 | yes |
| Software, dpr 1 | 30 | 0 | yes |
| GPU, dpr 1, mutation: rect presents copy nothing | — | 8360 (the two rows, max delta 14) | yes |

The sweep itself runs outside the profiled loads, so its own frames are not
counted; that it presents partially is shown by the mutation row (a full
present would have hidden the no-op copy). The first two designs of this
check were vacuous and passed the mutation:
their partial phase ended in the state the canvas already showed (the sweep
happened to end on the row it was compared on, and a jiggle on one row draws
no frame at all). The mark and the last row-to-row move are what make it
discriminate.

**Cursor and editor, real browser.** Pointer moves over the Places splitter,
the resize grip, a tree row and the tab strip set the canvas cursor to
col-resize, nwse-resize, pointer and grab. Opening Text puts focus in the
hidden text field; a click on the desktop returns it to the canvas; a click
in Text's body focuses the field at the caret (`165px,143px`, 19 px high).

**Debug tint.** Filer alone, `yore.skia.outputDamageDebug="1"`, the pointer
moved from Home to System over the Places tree (raw CDP): only the two rows
are tinted. (With Mail open the dot's damage re-covers last frame's tint each
frame, so the screenshot was taken without it.)

### Checkpoint

Full app set with Mail open, loads hover and idle (5 s each), `--gpu`,
interleaved A/B on the same tree: control = the kill switch
(`yore.skia.outputDamage=0`, every frame full), on = output damage (verify
and tint off). A fresh agent-browser session per run. CPU = the whole frame
sample (`duration`), p50 / p95 ms; GPU = the timer query per frame, p50 /
p95 ms, and summed over the load's frame span (ms/s). `Age 1` counts frames
drawn at buffer age 1; `Damaged` is the mean fraction of the surface.

| dpr | Load | Arm | Run | Frames | Age 1 | Damaged | CPU | Compose | GPU per frame | GPU ms/s | Untimed |
| --- | --- | --- | --- | ---: | ---: | ---: | --- | --- | --- | ---: | ---: |
| 1 | hover | kill switch | a | 349 | 0 | 100% | 2.55 / 3.28 | 1.17 / 1.35 | 2.69 / 2.88 | 162.8 | 1 |
| 1 | hover | on | a | 349 | 349 | 0.46% | 1.31 / 4.16 | 0.58 / 1.14 | 0.09 / 1.23 | 15.9 | 1 |
| 1 | hover | kill switch | b | 349 | 0 | 100% | 2.53 / 3.31 | 1.16 / 1.38 | 2.72 / 2.93 | 164.6 | 1 |
| 1 | hover | on | b | 349 | 349 | 0.46% | 1.06 / 3.55 | 0.51 / 0.98 | 0.10 / 1.24 | 16.2 | 1 |
| 1 | hover | kill switch | c | 349 | 0 | 100% | 2.75 / 3.51 | 1.28 / 1.39 | 2.65 / 2.80 | 158.3 | 1 |
| 1 | hover | on | c | 349 | 349 | 0.46% | 1.41 / 4.13 | 0.63 / 1.14 | 0.09 / 1.25 | 15.2 | 1 |
| 1 | idle | kill switch | a | 348 | 0 | 100% | 2.41 / 2.85 | 1.13 / 1.30 | 2.66 / 2.86 | 160.4 | 1 |
| 1 | idle | on | a | 349 | 349 | 0.47% | 2.25 / 5.26 | 1.06 / 2.38 | 0.11 / 0.78 | 10.3 | 2 |
| 1 | idle | kill switch | b | 348 | 0 | 100% | 3.30 / 3.97 | 1.60 / 1.89 | 2.71 / 2.89 | 163.6 | 1 |
| 1 | idle | on | b | 349 | 349 | 0.27% | 2.14 / 4.88 | 0.99 / 2.19 | 0.10 / 0.14 | 7.3 | 2 |
| 1 | idle | kill switch | c | 348 | 0 | 100% | 2.84 / 3.21 | 1.32 / 1.42 | 2.57 / 2.74 | 154.4 | 1 |
| 1 | idle | on | c | 348 | 348 | 0.31% | 1.50 / 1.84 | 0.66 / 0.78 | 0.08 / 0.09 | 6.2 | 1 |
| 2 | hover | kill switch | a | 349 | 0 | 100% | 2.60 / 3.18 | 1.19 / 1.29 | 4.06 / 4.28 | 242.9 | 1 |
| 2 | hover | on | a | 349 | 349 | 0.45% | 1.31 / 3.70 | 0.64 / 0.98 | 0.09 / 1.43 | 19.1 | 1 |
| 2 | hover | kill switch | b | 349 | 0 | 100% | 2.90 / 3.56 | 1.33 / 1.59 | 4.05 / 4.29 | 243.5 | 1 |
| 2 | hover | on | b | 349 | 349 | 0.45% | 1.73 / 5.01 | 0.80 / 1.41 | 0.09 / 1.33 | 18.3 | 1 |
| 2 | idle | kill switch | a | 348 | 0 | 100% | 2.51 / 2.88 | 1.21 / 1.34 | 4.04 / 4.24 | 241.2 | 1 |
| 2 | idle | on | a | 348 | 348 | 0.25% | 1.09 / 1.54 | 0.41 / 0.70 | 0.09 / 0.18 | 6.7 | 1 |
| 2 | idle | kill switch | b | 348 | 0 | 100% | 3.12 / 3.44 | 1.48 / 1.65 | 4.09 / 4.28 | 243.2 | 1 |
| 2 | idle | on | b | 348 | 348 | 0.26% | 2.09 / 3.36 | 0.91 / 1.57 | 0.09 / 0.15 | 6.7 | 1 |

The control arm reproduces the brief's baseline (Mail idle CPU p50 2.4-3.3
against 2.66 / 2.81; GPU 2.6-2.7 and 4.0-4.1 against 2.74 / 4.00). The
untimed frame is each load's last (its result arrives after the profiler
stops), as in the baseline; no disjoint or skipped query.

### Gate: **PASS** (on Mail-idle GPU ms/s)

- **Mail idle GPU ms/s:** dpr 1, 159.5 (mean of 3) to 7.9: **-95%**; dpr 2,
  242.2 to 6.7: **-97%**. GPU per frame p50 from 2.7 / 4.1 ms to 0.1 ms: the
  frame draws the dot's rect, not the desktop.
- **Hover p95 CPU did not improve (with clip paths; fixed by the cheap clips below):** dpr 1, 3.28-3.51 to 3.55-4.16; dpr 2,
  3.18-3.56 to 3.70-5.01 (a 0-40% rise, inside the run-to-run spread of the
  on arm). p50 halves (2.55-2.90 to 1.06-1.73). In the slowest 5% of hover
  frames (dpr 1, run c, 18 frames) observe is the same in both arms (1.49 /
  1.57 ms: the Filer window re-recording its raster when the hovered row
  changes) and submit is higher with damage on (1.46 against 0.92 ms); the
  mean over all frames still drops (2.85 to 1.84 ms). Idle p95 CPU is mixed
  (dpr 1: 2.85-3.97 to 1.84-5.26).
- **Not measured: the 2D copy and Viz.** The timer covers acquire to the
  flush; the `present()` copy into the visible canvas (now the damaged rects,
  about 0.3-0.5% of the surface, instead of all of it) and Chrome's
  compositor are outside it, so the browser's GPU saving is if anything
  understated. With the gate passing on the timer alone, no CDP GPU trace was
  taken.

### Cheap clips for multi-rect damage (fix rounds 1-2): shipped

The hover p95 rise above came with a higher submit (flush) in the slowest
frames: a multi-rect damage was composed under one clip path, which a GPU
rasterizes as a stencil mask. `clipRegion` (output-damage.ts) composes the
damage's bounding box under one `clipRect` when it is at most 1.5 times the
rects' area, else each rect in its own `clipRect` pass. Held in round 1
because every rect then composes under a `clipRect`, the case the dpr-1.5
tie hit (5-6 mismatches per boot); shipped once the tie was fixed.

Oracle with it: 0 mismatches at dpr 1, 1.5 (5 boots) and 2, and on software
(theme and resize included, genie skipped); the present check reads 0 px at
dpr 1 and 1.5.

A/B, kill switch as control, interleaved, full set with Mail, hover and idle
5 s, `--gpu` (dpr 1.5 and 2 by viewport emulation); submit = the flush phase,
mean of the slowest 5% of frames / of all, ms:

| dpr | Load | Arm | Run | Age 1 | CPU p50 / p95 | GPU per frame | GPU ms/s | Submit |
| --- | --- | --- | --- | ---: | --- | --- | ---: | --- |
| 1 | hover | kill switch | a | 0 | 2.60 / 3.31 | 2.81 / 2.99 | 169.1 | 0.89 / 0.82 |
| 1 | hover | on | a | 349 | 1.44 / 2.31 | 0.09 / 0.28 | 6.8 | 0.30 / 0.20 |
| 1 | hover | kill switch | b | 0 | 2.78 / 3.69 | 2.73 / 2.85 | 163.4 | 1.00 / 0.86 |
| 1 | hover | on | b | 349 | 1.46 / 2.43 | 0.09 / 0.25 | 6.6 | 0.30 / 0.20 |
| 1 | idle | kill switch | a | 0 | 2.61 / 2.87 | 2.77 / 2.94 | 165.1 | 0.89 / 0.81 |
| 1 | idle | on | a | 348 | 1.40 / 1.76 | 0.08 / 0.09 | 5.3 | 0.24 / 0.17 |
| 1 | idle | kill switch | b | 0 | 2.83 / 3.51 | 2.70 / 2.81 | 160.7 | 1.07 / 0.86 |
| 1 | idle | on | b | 348 | 1.35 / 1.80 | 0.08 / 0.09 | 5.3 | 0.25 / 0.18 |
| 1.5 | hover | kill switch | a | 0 | 2.99 / 3.99 | 3.36 / 3.57 | 203.0 | 1.15 / 0.94 |
| 1.5 | hover | on | a | 349 | 1.53 / 2.55 | 0.09 / 0.30 | 7.2 | 0.33 / 0.21 |
| 1.5 | hover | kill switch | b | 0 | 2.77 / 3.45 | 3.43 / 3.67 | 207.3 | 0.93 / 0.85 |
| 1.5 | hover | on | b | 349 | 1.43 / 2.19 | 0.09 / 0.29 | 7.2 | 0.29 / 0.19 |
| 1.5 | idle | kill switch | a | 0 | 2.94 / 3.59 | 3.38 / 3.59 | 204.2 | 1.11 / 0.91 |
| 1.5 | idle | on | a | 348 | 1.46 / 2.25 | 0.09 / 0.10 | 5.8 | 0.34 / 0.20 |
| 1.5 | idle | kill switch | b | 0 | 2.78 / 3.05 | 3.55 / 3.74 | 212.3 | 0.90 / 0.84 |
| 1.5 | idle | on | b | 348 | 1.56 / 1.72 | 0.09 / 0.10 | 5.6 | 0.22 / 0.19 |
| 2 | hover | kill switch | a | 0 | 2.86 / 3.58 | 3.96 / 4.20 | 236.0 | 0.97 / 0.89 |
| 2 | hover | on | a | 349 | 1.63 / 2.72 | 0.09 / 0.30 | 7.7 | 0.50 / 0.23 |
| 2 | hover | kill switch | b | 0 | 2.94 / 3.69 | 4.04 / 4.27 | 242.5 | 0.96 / 0.91 |
| 2 | hover | on | b | 349 | 1.80 / 3.25 | 0.09 / 0.28 | 7.7 | 0.39 / 0.24 |
| 2 | idle | kill switch | a | 0 | 2.91 / 3.40 | 3.83 / 4.17 | 225.2 | 1.13 / 0.92 |
| 2 | idle | on | a | 348 | 1.63 / 2.59 | 0.09 / 0.10 | 5.8 | 0.36 / 0.27 |
| 2 | idle | kill switch | b | 0 | 2.93 / 3.25 | 4.15 / 4.32 | 247.3 | 1.00 / 0.91 |
| 2 | idle | on | b | 348 | 2.15 / 3.00 | 0.09 / 0.10 | 5.9 | 0.36 / 0.29 |

- **Hover p95 CPU now drops at every scale:** dpr 1 3.31 / 3.69 to 2.31 /
  2.43 (-30 to -34%), dpr 1.5 3.99 / 3.45 to 2.55 / 2.19 (-36%), dpr 2 3.58
  / 3.69 to 2.72 / 3.25 (-12 to -24%). The slowest frames' flush falls from
  about 1 ms to 0.3-0.5.
- **Mail-idle GPU ms/s:** dpr 1 about 163 to 5.3 (-97%), dpr 1.5 about 208
  to 5.7 (-97%), dpr 2 about 236 to 5.8 (-98%).
- Both gate metrics now pass at dpr 1 and 1.5; at dpr 2 the GPU one does
  and hover p95 CPU improves short of 25%.

### Reproduce

```sh
# a fresh agent-browser session per run; dpr 2: set viewport 1440 900 2
S=od; bunx agent-browser --session $S --args "--no-sandbox" open about:blank
bunx agent-browser --session $S set viewport 1440 900
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$(bunx agent-browser --session $S get cdp-url)" \
  --url "http://127.0.0.1:5391/?user=Eric&saver=0&welcome=0&renderer=skia" \
  --gpu --loads hover,idle --local yore.skia.outputDamage=0          # control
#  ... --local yore.skia.outputDamage=1,yore.skia.outputDamageVerify=0,yore.skia.outputDamageDebug=0  # on
# correctness: --damage-verify (oracle tally in each load's `outputDamage`)
# present check: --loads hover --load-ms 3000 --skip mail,clock,text --present-verify
# software fallback: --args "--no-sandbox,--disable-3d-apis"; dpr 1.5: --force-device-scale-factor=1.5
```

## Output damage Task 9: the native Metal host keeps its output

### What changed

- **A persistent output texture** (`metal.mm`, `MetalHost::outputMode`). The
  host owns one BGRA8Unorm texture per geometry revision (`drawableSize`,
  `RenderTarget | ShaderRead`, private storage) with a Skia surface over it
  (`SkSurfaces::WrapBackendTexture`). A frame draws into the texture, not the
  drawable. `ys_frame_acquire(h, revision, info)` writes the buffer age (1 once
  the texture holds a presented frame, 0 when it is new) and the texture's
  surface handle. That handle is the same for every frame of one revision, and
  `ffi.ts` wraps it once, so the renderer sees one surface object and keys its
  previous frame by it.
- **Present** (`ys_frame_present(frame, rects, count)`): flush, `nextDrawable`,
  one blit-encoder copy of the whole texture into the drawable (whose contents
  CAMetalLayer leaves unknown), present, commit. `count` -1 is full damage and
  0 is no present. The copy is encoded on the present buffer from
  `host->queue`, so `gpuBusyMs` counts it; the GPU-time marker is still
  committed at acquire, before Skia records.
- **No drawable at present** (none free, or one from before a resize) is a
  skipped present, not an error. The texture keeps age 1, the host counts it
  (`skippedPresents` in `poll()`), and `ffi.ts`'s `present()` returns false;
  `scripts/native/desktop.ts` then has `retryFrame()` call `drawNow()`, whose
  full present copies the texture to the screen. Without that an idle desktop
  would show the stale frame until something changed. 0 skipped presents in
  every run below.
- **Age 0** on a new texture (first frame, resize, a new revision) or a new
  handle. A frame released without being presented keeps the age, as the
  browser presentation does: an empty-damage frame is released unpresented
  every idle frame, and the environment already makes the next frame full
  after a frame that drew but did not present (Task 7's `touched`).
- **The direct path stays**: `YORE_METAL_OUTPUT_TEXTURE=0` draws straight into
  the drawable at age 0, as before. `=1` forces the texture; unset, the
  library's build-time default (`kOutputTextureDefault`) applies, now **on**
  (the A/B below). `ffi.ts` passes the choice as `ys_host_create` flag bits.
- **Screenshot and capture** need no change: `desktop.ts` reads `frame.surface`
  before present, and with the texture on that is the texture, which always
  holds the complete frame.
- **Memory.** The texture costs 4 bytes per device pixel (11.8 MB at
  2048×1440) and belongs to the host. It sits outside every PictureBudget;
  nothing evicts it.
- **Headless and recording** (`headless-window.ts`). Age 1 after the first
  frame on the same raster, 0 when the raster is reallocated, 0 while an
  overlay is installed, and 0 on the first frame after the overlay is removed.
  The recording cursor overlay paints into the retained raster outside the
  renderer's damage, as wlroots' software cursor does.

### Correctness

Native desktop, full app set (Wrench, Text, Calc, Clock, Glyphs, Help,
Settings, Tasks, Mail, Filer), scale 2 (2048×1440), texture on.
`--damage-verify` turns on the output-damage oracle. Loads: hover the Filer
tree, idle, drag Filer, genie-minimize and restore Filer, theme dark then
light, resize the SDL window and back, the desktop cube, close Calc then
Tasks.

| Load | Frames | Age 1 | Full | Partial verified | Mismatches |
| --- | ---: | ---: | ---: | ---: | ---: |
| hover | 118 | 118 | 1 | 117 | 0 |
| idle | 123 | 123 | 0 | 123 | 0 |
| drag | 161 | 161 | 61 | 100 | 0 |
| genie minimize | 308 | 308 | 217 | 91 | 0 |
| theme | 100 | 98 | 2 | 98 | 0 |
| resize | 100 | 98 | 4 | 96 | 0 |
| cube | 348 | 64 | 284 | 64 | 0 |
| close | 127 | 127 | 39 | 88 | 0 |

The verify oracle slows frames down, so the counts are lower than in the A/B.
A theme switch and a resize each give exactly one age-0 frame. The cube's
frames draw at age 0 while it runs. Two earlier runs (one with
`YORE_METAL_OUTPUT_TEXTURE=1`, before the default changed) also read 0
mismatches.

**Present check** (`--pixel-check`, its new `presentCheck`). After the loads,
with the pointer parked, the texture is read between frames: that is what the
last present copied to the screen. It is compared with the same state drawn in
full (kill switch on).

| Run | shown vs full | partial again vs full | mark vs full | mark cleared vs full |
| --- | ---: | ---: | ---: | ---: |
| full set | 0 px | 0 px | 36 px (Δ228) | 0 px |
| without Mail, Clock, Text | 0 px | 0 px | 36 px (Δ228) | 0 px |
| full set, default library | 0 px | 0 px | 36 px (Δ228) | 0 px |

The mark row proves the check can fail. A 6×6 mark is painted onto the texture
outside any damage. A frame with damage on keeps it (36 px differ), and a full
frame clears it. With the verify oracle on, the oracle also caught the mark
(its one `[skia-output-damage] mismatch`, at rect 4,4–10,10) and repaired the
frame in full. The screenshot after all the loads shows no trail from the
drag, the genie or the closed windows.

### A/B: direct (A) against the texture (B)

Run on one library, interleaved: A = `YORE_METAL_OUTPUT_TEXTURE=0`,
B = `=1`, and B′ = texture with the kill switch (`YORE_SKIA_OUTPUT_DAMAGE=0`),
so every frame is full and also pays for the copy. All runs used
`YORE_SKIA_GPU_TIME=1` and the verify oracle off. Setup: native, full set,
scale 2, 120 Hz display, 5 s loads, the shared M1 Pro. Busy ms/s is the summed
`gpuBusyMs` over the load's wall time.

| Load | A busy ms/s (3 runs) | B busy ms/s (3 runs) | B′ busy ms/s (2 runs) |
| --- | --- | --- | --- |
| Mail idle | 481.5, 492.2, 470.8 | 35.2, 33.9, 34.2 | 489.5, 492.6 |
| hover | 496.0, 495.2, 470.2 | 35.8, 35.8, 35.8 | 480.4, 490.7 |
| drag (device-pixel) | 479.6, 478.9, 475.8 | 164.1, 155.9, 155.9 | 476.7, 489.8 |
| desktop cube | 417.8, 415.0, 411.7 | 291.9, 282.3, 278.0 | 421.6, 424.7 |
| genie minimize | 457.9 | 249.1 | 476.2 |

| Load | Arm | GPU busy p50 / p95 | Compose CPU p50 / p95 | Interval p50 / p95 | GPU idle gap p50 |
| --- | --- | --- | --- | --- | --- |
| Mail idle | A | 3.96-4.06 / 4.16-4.37 | 0.85-1.02 / 0.98-1.18 | 8.18-8.38 / 10.2-10.5 | 2.76-3.22 |
| Mail idle | B | 0.28 / 0.28-0.39 | 0.40-0.48 / 0.57-0.74 | 8.14-8.50 / 10.0-10.8 | 7.71-8.05 |
| Mail idle | B′ | 4.17-4.19 / 4.26-4.34 | 0.89-0.98 / 1.04-1.06 | 8.20-8.24 / 10.3 | 3.73-3.77 |
| drag | A | 3.96-3.99 / 4.15-4.23 | 0.87-0.99 / 1.0-1.14 | 8.14-8.31 / 10.2-10.3 | 2.80-3.12 |
| drag | B | 0.28 / 4.20-4.55 | 0.44-0.50 / 0.97-1.02 | 8.16-8.47 / 10.3-10.5 | 7.47-7.57 |
| cube | A | 3.52-3.55 / 4.30-4.38 | 0.82-0.87 / 0.97-1.15 | 8.33-8.36 / 10.1-10.2 | 2.65-2.79 |
| cube | B | 2.95-3.12 / 4.39-4.59 | 0.66-0.73 / 0.92-0.99 | 8.23-8.46 / 9.9-10.0 | 5.27-5.53 |

- Every arm presented every frame (693-697 per 5 s load, 952-955 for the
  cube) and timed all of them, 1 Skia buffer each. The display paces all
  three arms: interval p50 is 8.1-8.5 ms in each.
- **B's floor.** A Mail-dot frame (tiny damage plus the whole-texture copy)
  costs 0.28 ms of GPU busy. Without Mail (`--skip mail`, two pairs), a
  clock-tick frame costs 0.89 ms against A's 3.95. Busy ms/s there: idle
  8.1 / 4.9 against 1.3 / 4.5, hover 32.4 / 28.0 against 4.3 / 4.0. In one B
  run all seven idle frames were full by damage (a union over half the
  output). They did not recur in a traced re-run, so the cause is unknown.
- **The copy's cost** is B′ against A: +0.1 to +0.2 ms busy per full frame
  (4.13-4.20 against 3.96-4.10), and busy ms/s within A's own spread. Compose
  CPU is +0.05 to +0.1 ms.
- `gpuLatencyMs` drops from 4.4-4.7 to 0.55-0.6 ms under B. That is pacing,
  not cost: the present buffer is now committed after `nextDrawable`, once
  Skia's work is queued.

### Decision: **the output texture is the default**

The rule: B becomes the default only if its idle saving exceeds its
drag/full-damage regression in busy ms/s, beyond the run-to-run spread
(busy 3.4-4.3 ms).

- The idle saving is about 450 busy ms/s (481 → 34), and hover's is the same.
- Drag saves about 320 ms/s; with every frame of a drag full it would not.
- The full-damage regression (B′ against A) is 0-20 busy ms/s, or 0.1-0.2 ms
  a frame. That is inside the spread.
- Even the cube and genie loads, which are mostly full frames, come out ahead
  under B (415 → 284, 458 → 249), because their gaps go partial.

`kOutputTextureDefault = true`; `YORE_METAL_OUTPUT_TEXTURE=0` restores the
direct path.

### Reproduce

```sh
LIB=<libyore-skia.dylib>
for arm in 0 1; do   # interleave; a third arm adds YORE_SKIA_OUTPUT_DAMAGE=0
  YORE_METAL_OUTPUT_TEXTURE=$arm bun scripts/perf/skia-output-damage-native-baseline.ts \
    --library $LIB --loads idle,hover,drag,cube,minimize --out ab-$arm.json
done
# no-Mail: add --skip mail --loads idle,hover
# correctness: --load-ms 4000 --loads hover,idle,drag,minimize,theme,resize,cube,close --damage-verify
# present check (oracle off): --loads hover,drag,minimize,theme,resize,close --pixel-check --screenshot after.png
```

## Output damage Task 10: window effects report bounded damage

### What changed

- **`advance` plans the frame** (`skia-window-effects.ts`). It moves the
  effects to this frame's instant before the roots prepare (morph geometry,
  wobble springs, and now a run's `onFrame`, so a sheet's sliding parent
  prepares where it is drawn), then works out the frame's damage from the
  same code `paint` draws with. The renderer reads `outputDamage()` after
  `advance` (it read it before). Non-empty damage still means "effects
  active": the R2 guard composes a second pass whole.
- **Bounded, desktop CSS px, this frame's draws and the last frame's:**
  genie and sheet = each mesh's vertex box, the snapshot (capture) rects and
  the target; flip = the quad's box; wobble = each window's mesh box (a new
  wobble also repaints the live window it replaces); quad dissolves (fade,
  wipe, interlace: close and reveal) = the snapshot rect, because the shared
  quad program keeps every corner inside it for a tilt of 0-90 degrees;
  morph = the frame rects with their gutter. Every box gets a 1 px margin.
- **Full:** a run's first frame (it captures), its last frame (it settles
  inside `paint`), a run whose windows went, a particle dissolve (burn, dust:
  their travel is in the shader), a pending close capture, and the cube.
- **The frame after a run or wobble ends** repaints its last draw and its
  windows' live rects (it was full).
- **A safety net:** `paint` checks each draw against the plan, and that it
  starts or ends nothing on a bounded frame. If it does, `takeOverflow()` is
  true and the renderer composes the frame whole, logging
  `[skia-output-damage] window effects drew outside their damage` under the
  debug flags. 0 overflows in every run below.
- A frame's clock is kept from `advance` until the next one, and morphs,
  wobbles and `onFrame` move at most once per instant, so a second compose
  in one frame (R2, the verify oracle) paints the same picture.

### Correctness

`--damage-verify` (the oracle compares every clipped frame with a full
compose of the same state), loads `minimize,maximize,sheet,wobble,close`
(4 s each; the browser script gained these loads, the native script
`maximize`, `sheet` and `wobble`). `effects bounded/full` counts the effects'
damage reads while one ran.

| Host | Load | Frames | Full | Partial verified | Mismatches | Overflows | Effects bounded / full |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| browser dpr 1 | genie min/restore | 241 | 103 | 138 | 0 | 0 | 123 / 12 |
| browser dpr 1 | maximize (morph) | 223 | 88 | 135 | 0 | 0 | 64 / 12 |
| browser dpr 1 | sheet | 169 | 8 | 161 | 0 | 0 | 45 / 8 |
| browser dpr 1 | wobble drag | 186 | 39 | 147 | 0 | 0 | 61 / 0 |
| browser dpr 1 | close (fade) | 121 | 6 | 115 | 0 | 0 | 12 / 4 |
| browser dpr 2 | genie min/restore | 109 | 56 | 53 | 0 | 0 | 56 / 8 |
| browser dpr 2 | maximize (morph) | 95 | 42 | 53 | 0 | 0 | 26 / 8 |
| browser dpr 2 | sheet | 92 | 8 | 84 | 0 | 0 | 20 / 8 |
| browser dpr 2 | wobble drag | 75 | 28 | 47 | 0 | 0 | 35 / 0 |
| browser dpr 2 | close (fade) | 64 | 6 | 58 | 0 | 0 | 6 / 4 |
| native scale 2 | genie min/restore | 325 | 227 | 98 | 0 | 0 | 209 / 12 |
| native scale 2 | maximize (morph) | 229 | 93 | 136 | 0 | 0 | 69 / 12 |
| native scale 2 | sheet | 159 | 12 | 147 | 0 | 0 | 47 / 8 |
| native scale 2 | wobble drag | 245 | 122 | 123 | 0 | 0 | 117 / 0 |
| native scale 2 | close (fade) | 109 | 6 | 103 | 0 | 0 | 12 / 4 |

Browser: Vite, `?renderer=skia`, ANGLE Metal (M1 Pro), the full app set.
Native: the Task 9 library (no native source changed), output texture on.
A browser screenshot after the loads (dpr 2) matched a kill-switch frame of
the same state except the Mail tray dot (26×26 device px, animating).
Morph frames are mostly full for a reason outside the effects: a window
resized every frame paints direct after three misses, and a direct paint's
extent is unknown to the compositor (`#boundsNow` → null).

### GPU: Task 9 head (before) against Task 10 (after)

Interleaved, a fresh agent-browser session per run, `--gpu`, 5 s loads,
browser dpr 1 (1440×900); native scale 2 (2048×1440), `YORE_SKIA_GPU_TIME=1`.
"Before" is commit 4d8a910c9's tree (effects always full) in its own
worktree and Vite server, driven by the same script.

| Host | Load | Arm | GPU ms/s (per run) | Full frames | Mean damaged |
| --- | --- | --- | --- | ---: | ---: |
| browser | genie | before | 88.7, 89.1, 88.4 | 186-187 / 373 | 0.50 |
| browser | genie | after | 57.6, 56.7, 58.9 | 110-111 / 373 | 0.39 |
| browser | wobble | before | 52.8, 50.9, 51.2 | 104-105 / 378 | 0.28 |
| browser | wobble | after | 15.4, 14.8, 15.7 | 33-34 / 378 | 0.17 |
| native | genie | before | 245.4, 252.4 (busy) | 354-356 / 742 | 0.48 |
| native | genie | after | 251.6, 253.5 | 357 / 740 | 0.49 |
| native | wobble | before | 158.2, 163.1 | 205-207 / 748 | 0.28 |
| native | wobble | after | 163.1, 156.7 | 205-208 / 747 | 0.28 |
| native | genie | kill switch | 475.2 | 740 / 740 | 1 |
| native | wobble | kill switch | 511.5 | 748 / 748 | 1 |

- Browser: genie −35%, wobble −70% GPU ms/s; GPU p95 per frame for the
  wobble 2.8-2.9 → 0.9 ms. CPU frame duration is unchanged (p50 3.0-3.6 ms
  genie, 1.5-1.6 ms wobble, in both arms).
- Native: no change. On the 1024×720 CSS native desktop the effect's rects
  (a genie from Filer to the taskbar; the wobbled Filer swept ±200 px) cover
  more than half the output, so `OUTPUT_DAMAGE_FULL_FRACTION` makes those
  frames full either way: the effects report bounded (339 of 351 reads) and
  the union goes full. The gaps between effects were already partial.

### GPU: kill switch against output damage on

The brief's arm: the same Task 10 tree, every frame full
(`--local yore.skia.outputDamage=0` in the browser, `YORE_SKIA_OUTPUT_DAMAGE=0`
natively) against output damage on, interleaved, a fresh session per run,
after the fix round (overflow net, below). The kill switch takes: its frames
draw at age 0.

| Host | Load | Kill switch (per run) | On (per run) |
| --- | --- | --- | --- |
| browser dpr 1 | genie | 161.9, 167.4, 168.0 ms/s | 58.3, 60.8, 58.1 ms/s |
| browser dpr 1 | wobble | 162.0, 167.7, 162.7 ms/s | 16.6, 15.8, 15.4 ms/s |
| native | genie | 481.3, 474.0 busy ms/s | 256.9, 254.5 busy ms/s |
| native | wobble | 484.3, 485.9 busy ms/s | 165.9, 158.2 busy ms/s |

The parent-commit delta above is what Task 10 itself saves (browser only);
the kill switch compares against no output damage at all.

**Fix round 1.** `paint`'s overflow check now uses the plan `advance`
published (the one the renderer read), and flags the frame when the effects
were replanned since (a run queued, a wobble grabbed, a close capture asked
for by a prepare- or blit-time callback). Before, such a replan dropped the
plan and the check with it, so a run started inside a clipped frame went
unflagged. Oracle after the fix: browser dpr 1 and 2 and native, the same
five loads, 0 mismatches and 0 overflows.

### Reproduce

```sh
# browser correctness, dpr 1 and 2 (set viewport 1440 900 2)
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$CDP" --url "$URL" \
  --damage-verify --loads minimize,close,wobble,maximize,sheet --load-ms 4000
# browser GPU: --gpu --loads minimize,wobble, against a worktree of the parent commit,
#   and with --local yore.skia.outputDamage=0 (kill switch) against =1
# native: --library <dylib> --load-ms 4000 --loads minimize,maximize,sheet,wobble,close --damage-verify
```

## Output damage Task 11: bounded damage for non-window roots

### What changed

- **A display list that re-records reports what changed, not its bounds**
  (`#prepareDisplayList` → `#displayListDamage` in `skia-renderer.ts`).
  Each kept record snapshots the root's laid-out nodes and painted extents.
  The next record diffs against that snapshot with the synchronous scene diff
  the window path uses (`#snapshotDamage`, split out of `#syncSceneDamage`):
  every node the scene log names or whose laid-out node differs, at its old
  and new extent. Display-list roots always lay out synchronously.
- The painter's direct reads join the damage like the window path's: the old
  and new hover, link hover, scrollbar hover and focus targets' extents. A
  root that animates (the Mail dot) adds its animating regions, since a
  record paints them at a new instant. Both paths share one helper
  (`addInteractionDamage`).
- **A hover-driven ancestor reveal is covered.** The layout resolves a
  node's style from its interaction (`hovered`, `parentHovered`, ...), so a
  node a hovered ancestor reveals (a row's hover actions, a close button)
  comes out with a different `LaidOutNode` when the pointer enters or leaves
  that ancestor, though neither the scene nor its box changed. The snapshot
  diff sees the laid-out node differ and damages the revealed node at its old
  and new extent, in addition to the hover targets above.
- **Old ∪ new bounds stay** whenever any of these hold. Nothing names the
  change, so nothing bounds it:
  - It is the first record, or the last presentation was not this list
    (direct, once, budget).
  - The root moved since its last prepare.
  - The animating set changed.
  - An input other than scene, layout or interaction changed. This covers
    `invalidate()`, fonts, images, masks, palette and colour scheme, reduced
    motion and scale, so a theme switch is bounds.
  - The scene log is gone or more than 128 nodes changed.
  - An extent is unbounded, or the union exceeds half the root.
- Reuse, the animating-extents path, sampled surfaces, mirrors and direct
  paints are unchanged.
- `scripts/perf/skia-output-damage-baseline.mjs` gains four loads:
  - `taskbar`: a hover sweep along the taskbar and tray.
  - `start`: the Start menu opened, hovered and closed.
  - `popover`: a context menu opened, hovered and closed.
  - `theme`: dark/light through emulated `prefers-color-scheme`, plus an
    accent change.

  The raw output also keeps each frame's damage rects (`outputDamage.list`).

### Correctness

`--damage-verify`, every age-1 frame compared with a full compose of the
same state. Browser on ANGLE Metal (M1 Pro), Vite, `?renderer=skia`, app set
without Wrench (Mail open, so its dot animates beside the clock), 1440×900.
The idle loads ran 65 s so they cross a minute boundary: the taskbar clock
shows minutes.

| dpr | Load | Frames | Full | Partial verified | Mismatches |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | idle 65 s (one clock tick) | 1729 | 0 | 1721 | 0 |
| 1 | taskbar hover | 241 | 30 | 209 | 0 |
| 1 | Start menu | 369 | 252 | 109 | 0 |
| 1 | context menu | 247 | 57 | 182 | 0 |
| 1 | theme + accent | 216 | 13 | 195 | 0 |
| 2 | idle 65 s (one clock tick) | 749 | 0 | 741 | 0 |
| 2 | taskbar hover | 111 | 1 | 102 | 0 |
| 2 | Start menu | 163 | 98 | 57 | 0 |
| 2 | context menu | 121 | 30 | 83 | 0 |
| 2 | theme + accent | 96 | 8 | 80 | 0 |

- The `[skia-damage]` display-list checks all matched.
- The clock-tick frame re-recorded the taskbar (`changed: scene,layout`) and
  damaged only two areas, verified `match`:
  - dpr 1: the time text and the Mail dot, (1196, 861) 94×39 device px.
  - dpr 2: (2393, 1724) 185×76 device px.
- dpr 2 was set by viewport emulation (`set viewport 1440 900 2`).
- The Start menu's full frames are the menu itself and its submenus, which
  are new roots. Task 11 does not change that.

### Clock tick: damage and GPU

The idle desktop with Filer alone open (no Mail dot, no Clock window), so the
65 s idle load draws exactly one frame: the taskbar clock's minute tick.
Browser dpr 1, `--gpu`, a fresh session per run, interleaved. "Before" is the
Task 10 head (191855918) served from its own worktree.

| Arm | Damaged fraction per tick | GPU ms for the tick frame | GPU ms/s over 65 s |
| --- | --- | --- | --- |
| before (Task 10) | 0.0344, 0.0344 (the whole strip) | 1.18, 0.93 | 0.018, 0.014 |
| Task 11 | 0.00088, 0.00088 (the time text) | 1.56, 0.74 | 0.024, 0.011 |
| kill switch | 1, 1 | 2.62, 3.24 | 0.040, 0.049 |

- The tick's damage is 39 times smaller, about 1,140 px² against the
  1440×31 strip.
- At this size, GPU time per frame is fixed cost and noise. Two samples per
  arm cannot separate a 1,140 px² text redraw from a strip redraw. Against the
  kill switch, the gain is the output damage of Tasks 6–8.
- The no-Mail app set (Clock window open) is dominated by the Clock face's
  once-a-second frames, most of them full in both arms. GPU ms/s over 65 s:
  - before: 3.6
  - Task 11: 2.8
  - kill switch: 4.2

  These are single runs; the taskbar tick is one frame in 65.
- Native was not measured.

### Reproduce

```sh
# correctness (dpr 1; dpr 2 with set viewport 1440 900 2)
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$CDP" --url "$URL" --skip wrench \
  --damage-verify --paint-trace --loads idle,taskbar,start,popover,theme --load-ms 6000
# ...and --loads idle --idle-ms 65000 for a clock tick
# clock tick: --skip every app but filer --gpu --loads idle --idle-ms 65000,
#   against the parent commit's worktree and with --local yore.skia.outputDamage=0
```

## Output damage Task 12: opaque regions

### What changed

- **A window root reports an opaque region** (`RootPresentation.opaque`, wlroots'
  `set_opaque_region`): its frame rect, snapped inward to whole device pixels
  and inset one more (`toDeviceInner`), only when every pixel it presents
  there is provably opaque (`#opaqueNow` in `skia-renderer.ts`). The test is
  `hostOpaque`'s, plus what the Skia frame can do that the DOM's cannot:
  - a window root, settled: no roll (`shade`), morph (`effectGeometry`),
    frame motion, or held raster (deferred work, held presentation, pending
    bulk layout: it may show an older state);
  - blit plan cached or direct, and prepared in this composition;
  - composite opacity 1 (an inactive 0.92 window is never opaque);
  - the root's own background an opaque solid (resolved alpha 1, not
    `inherit`) over a square border box: no inset, radius, transform,
    motion, animation, mask, backdrop blur, brightness or saturation;
  - no window mirror, no video, and every canvas (surface, worker, drawing)
    declared `opaque`.

  Everything else in a window paints source-over onto that background, so it
  stays opaque. Client-decorated windows have no background and are never
  opaque.
- **On a clipped frame with the window effects idle** (no run, wobble,
  settle or close capture), three things use the regions:
  - a change wholly under an opaque root above it damages nothing
    (`occludeContent`, before `diffRoots`; bounds, opacity, stacking and
    visibility changes still damage their whole extent);
  - in each pass, a root is drawn only under `subtractOpaque(pass ∩ its
    bounds, opaque regions above it)`, under `clipRegion`'s cheap clips (its
    bounding box, or each rect), and skipped when that is empty (trace
    outcome `blit:skipped occluded`); the background is painted only where
    no opaque region covers;
  - a root its opaque roots above cover wholly on screen is **occluded**:
    not presented. `#deliverWorkerFrames` no longer re-invalidates it (only
    a root behind an effect snapshot is), so its worker's frame callback
    waits: occlusion parks it. The canvases its prepare sampled while
    covered are presented with the first frame that presents it again, so
    the worker resumes when it is uncovered.
- Full frames and the verify oracle's reference compose never occlude, so a
  wrong opaque claim is a mismatch. On a match, the frame presents what its
  own compose drew (the oracle's whole compose no longer marks every root
  presented, so worker callbacks are the same with the oracle on).
- Occluded roots still prepare, and so still touch their pictures in the
  budget generation: an uncovered root blits at once instead of re-recording.
- Switch: `yore.skia.opaqueRegions=0` (native `YORE_SKIA_OPAQUE_REGIONS=0`).
  With `outputDamageDebug` or `outputDamageVerify` on, each
  `yoreOutputDamage.frames()` entry carries `occlusion` (the root ids with a
  region and those occluded, or why it was off).
- Baseline loads: `occlude` (Mail and Filer traded active three times,
  Filer maximized over the Clock and restored, Calc closed; reports the
  frames whose damage meets the Clock window while covered and after) and
  `covered` (Filer maximized, the idle part only). The native baseline has
  both, and counts `occludedFrames`.

### Correctness

Browser on ANGLE Metal (M1 Pro), Vite, `?renderer=skia`, app set without
Wrench, 1440×900; `--damage-verify` (every age-1 frame against a full
unoccluded compose). Native: Task 9 dylib, scale 2.

| Host | Load | Partial verified | Frames with occluded roots | Mismatches |
| --- | --- | ---: | ---: | ---: |
| browser dpr 1 | drag Filer over the others | 139 | 150 | 0 |
| browser dpr 1 | occlude | 489 | 440 | 0 |
| browser dpr 1.5 (`--fractional`) | hover, drag, occlude | 80, 84, 309 | 80, 111, 276 | 0 |
| browser dpr 2 | hover, drag, occlude | 50, 56, 224 | 50, 72, 200 | 0 |
| native scale 2 | hover, drag, occlude | 135, 112, 398 | 135, 112, 360 | 0 |

- Clock face behind maximized Filer (2.5 s each phase, browser): frames
  damaging the Clock window 0 while covered and 3 after uncovering (dpr 1,
  1.5 and 2). The parent commit draws 4 while covered.
- dpr 1.5: 11 `[skia-damage]` window-repaint differences (a one-pixel column
  of one window's bounded repaint), identical on the parent commit: not
  this task.

### GPU: a maximized window over the rest

`covered`, 6 s, two interleaved runs per arm. Browser dpr 1 `--gpu` (GL
time of the page's CanvasKit context); native `gpuBusyMsPerSecond`.

| Host | Arm | GPU ms/s |
| --- | --- | --- |
| browser | opaque regions on | 5.45, 5.16 |
| browser | `opaqueRegions=0` | 5.48, 5.21 |
| browser | kill switch | 156.4, 153.4 |
| native | opaque regions on | 36.0, 33.4 |
| native | `YORE_SKIA_OPAQUE_REGIONS=0` | 36.5, 34.1 |
| native | kill switch | 471.8, 474.2 |

- **No measurable gain here.** Mail's pulsing dot is in the taskbar tray,
  which stacks above every window, so a maximized window never covers it;
  every frame still damages the tray rect, and nothing under it is opaque.
  The browser's mean damaged fraction drops 0.0029 → 0.0012 (the covered
  windows' own changes are gone), at the noise floor of GPU time.
- Without Mail (`--skip wrench,mail`) the idle desktop draws 7–14 frames in
  6 s in every arm (3–4 ms/s), and most are full: a window whose text
  changes every second goes direct after three misses, and a direct window
  with no current extent has unknown bounds (full damage). Opaque regions
  apply only to clipped frames, so they do not help it. Pre-existing.
- Where it does apply: covered worker canvases stop drawing (the Clock face
  above), and a change under an opaque window presents nothing.

### Reproduce

```sh
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$CDP" --url "$URL" --skip wrench \
  --damage-verify --loads hover,drag,occlude --load-ms 5000   # add --fractional at dpr 1.5
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$CDP" --url "$URL" --skip wrench --gpu \
  --loads covered --load-ms 6000 --local yore.skia.outputDamage=1,yore.skia.opaqueRegions=1
#   arms: yore.skia.opaqueRegions=0; yore.skia.outputDamage=0 (set every key each run:
#   localStorage keeps the last run's)
bun scripts/perf/skia-output-damage-native-baseline.ts --library "$LIB" --skip wrench \
  --loads covered --load-ms 6000   # YORE_SKIA_OPAQUE_REGIONS=0, YORE_SKIA_OUTPUT_DAMAGE=0
```

## Output damage Task 13: the final scorecard

The finished feature, measured on this tree (`17c7ec2a7`, plus a `cube` load
added to the browser baseline script) against its own kill switch. How it
works and the flags: `docs/skia-output-damage.md`.

### Method

- **Arms.** *off* is the kill switch (`localStorage["yore.skia.outputDamage"]="0"`
  in the browser, `YORE_SKIA_OUTPUT_DAMAGE=0` natively): every frame is age 0
  and full, which is what the desktop did before the feature on this tree
  (opaque regions and the output texture stay as shipped). *on* is the
  default. Nothing else differs.
- **Interleaved, two runs per cell.** Per host: run 1 off, on; run 2 on, off.
  A fresh agent-browser profile per run (native: a fresh process), the same
  dev server. Each cell below shows both runs where the two differ ("a / b");
  CPU and interval columns are the mean of the two runs' p50 or p95.
- **App set.** Text, Calc, Clock, Glyphs, Help, Settings, Tasks, Mail and
  Filer (`--skip wrench`, as Tasks 10-12; the start-of-session baseline above
  used the full set). The no-Mail set also skips Mail. Native cannot skip Mail
  (`appWindows("mail")` stays 1), so it has the Mail set only.
- **Loads, 5 s each.** idle; hover (a sweep over Filer's Places tree); drag
  (Filer's titlebar, device-pixel steps, 60 Hz); genie minimize and restore;
  wobble (a drag with wobbly windows, let go and grabbed again); cube (the
  desktop cube to the next desktop and back, every 1.2 s); covered (Filer
  maximized over the rest, idle); occlude (active window traded, Filer
  maximized over the Clock and restored, a window closed).
- **Metrics.**
  - *Browser:* `GPU ms/s` is the summed GL time of the page's CanvasKit
    context per second of the load's frame span (`yore.skia.gpuTimerDebug`,
    `EXT_disjoint_timer_query_webgl2`). **It excludes the present copy
    (`drawImage` into the visible canvas) and the browser's own compositing
    (Viz).** CPU is the whole frame sample (`duration`), p50 and p95 ms.
    Interval is the rAF callback interval, so it is quantized to 16.67 ms.
  - *Native:* `gpuBusy ms/s` is the summed `gpuBusyMs` per second of the
    load's wall time (`YORE_SKIA_GPU_TIME=1`: the union of Skia's command
    buffers' GPU spans and the present buffer's, **the present copy included**).
    Compose is the CPU compose phase. The native frame sample (`duration`)
    includes waiting on display pacing, so it sits at the display period
    whatever the work; read compose for native CPU.
  - *Both:* mean damage is the mean damaged fraction of the surface over the
    load's frames (`noteSkiaDamage` rects); off is 1 by construction.
- **Environment.** One MacBook Pro (Apple M1 Pro, 10 cores) that was also
  running other agents' work, so sub-millisecond differences are noise.

| Run | Renderer | dpr | Surface |
| --- | --- | --- | --- |
| Browser GPU | ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro), HeadlessChrome 156 | 1 | 1440x900 CSS |
| Browser GPU | the same | 2 (`set viewport 1440 900 2`) | 2880x1800 px |
| Browser SwiftShader | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), `--use-angle=swiftshader --enable-unsafe-swiftshader` | 1 | 1440x900 CSS |
| Native Metal | Apple M1 Pro (Metal), Skia Ganesh, SDL3 window, 120 Hz display, output texture on | 2 | 1024x720 logical, 2048x1440 px |

**SwiftShader is a software rasterizer on the CPU.** Its "GPU ms/s" is the
timer query on that emulated device, so it measures software raster work, not
a GPU; it is labelled and kept apart. It also holds the page to 20-40 fps and
the frame counts differ between arms (off draws fewer frames because each
costs more), which is why its GPU ms/s varies more between the two runs of a
cell.

### Headline: GPU ms/s, Mail open, off to on (mean of two runs)

| Load | Browser GPU dpr 1 | Browser GPU dpr 2 | Native Metal (gpuBusy, dpr 2) |
| --- | --- | --- | --- |
| idle | 153 to 5.1 (-97%) | 227 to 6.5 (-97%) | 465 to 33.7 (-93%) |
| hover | 158 to 6.4 (-96%) | 229 to 7.1 (-97%) | 461 to 35.1 (-92%) |
| drag | 156 to 12.2 (-92%) | 225 to 21.7 (-90%) | 460 to 153 (-67%) |
| genie minimize | 157 to 53 (-66%) | 224 to 79 (-65%) | 447 to 231 (-48%) |
| wobble | 156 to 11.8 (-92%) | 288 to 138 (-52%) | 419 to 105 (-75%) |
| cube | 174 to 128 (-26%) | 246 to 177 (-28%) | 415 to 272 (-35%) |
| covered (maximized Filer) | 149 to 5.9 (-96%) | 225 to 5.4 (-98%) | 443 to 33.5 (-92%) |
| occlude | 117 to 13.5 (-88%) | 174 to 18.2 (-90%) | 452 to 58.8 (-87%) |

For context, the start-of-session figures above: Mail-open idle cost 2.7
ms/frame of browser GL time at dpr 1 (about 162 ms/s at 60 Hz) and 3.5 ms of
GPU busy per native frame (about 420-470 ms/s at 120 Hz). The off arm
reproduces both, so the kill switch is a faithful control.

What the table says:

- **A desktop that is only waiting is now nearly free.** Mail's 6x6
  attention dot used to keep every pixel recomposited every frame; now idle,
  hover and a maximized window cost 5-7 ms/s in the browser and about 34 ms/s
  natively (which includes the present copy of the whole texture on every
  frame the dot pulses; the split was not measured).
- **The cost now follows what moves.** Drag (mean damage 0.37-0.39 of the
  screen in the browser sweep: the window's old and new rects) and wobble sit
  between idle and the effects; the genie's mesh and the cube's full-surface
  effect are the floor.
- **The cube is full by design** (a desktop effect that draws over every
  root), so its saving is the idle gaps between transitions, not the frames
  themselves.
- **Native drag only gains 67%**: the native frame still copies the whole
  output texture into the drawable every frame, and a moving window's damage
  (28% of the surface on average) is a real redraw.

### Full tables

Browser GPU/SwiftShader columns: `GPU ms/s` is the timer query described
above, off then on, one value per run. CPU columns are the whole frame sample
in ms (mean of the two runs).

#### Mail open, browser GPU, dpr 1

| Load | GPU ms/s off | GPU ms/s on | CPU p50 off | CPU p50 on | CPU p95 off | CPU p95 on | Interval p50 off / on | Frames off | Frames on | Mean damage on |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle | 154.4 / 151.4 | 4.9 / 5.2 | 2.66 | 1.54 | 2.94 | 1.73 | 16.67 / 16.67 | 348 | 348 | 0.0016 / 0.0016 |
| hover | 158.8 / 156.8 | 6.3 / 6.4 | 2.62 | 1.48 | 3.55 | 2.31 | 16.67 / 16.67 | 350 | 348 | 0.0032 / 0.0032 |
| drag | 156.9 / 155.9 | 12.4 / 11.9 | 2.52 | 1.98 | 3.25 | 2.9 | 16.67 / 16.67 | 349 | 349 | 0.3795 / 0.3922 |
| genie minimize | 157.2 / 156.7 | 52.3 / 54.5 | 3.13 | 2.77 | 5.03 | 5.5 | 16.67 / 16.67 | 374 | 374 | 0.4262 / 0.4254 |
| wobble | 158.3 / 153.2 | 11.6 / 12 | 2.87 | 1.96 | 3.67 | 3.15 | 16.67 / 16.67 | 376 | 377 | 0.0683 / 0.0682 |
| cube | 175 / 173.2 | 127.2 / 129.3 | 2.48 | 2.31 | 3.52 | 3.12 | 16.67 / 16.67 | 482 | 481 | 0.6682 / 0.6658 |
| covered | 150.1 / 147.9 | 6.6 / 5.2 | 2.55 | 1.46 | 3 | 2.26 | 16.67 / 16.67 | 348 | 348 | 0.0027 / 0.0012 |
| occlude | 118.3 / 116.1 | 13.7 / 13.3 | 2.63 | 1.5 | 4.74 | 4.08 | 16.67 / 16.67 | 982 | 981 | 0.0512 / 0.0508 |

#### Mail open, browser GPU, dpr 2

| Load | GPU ms/s off | GPU ms/s on | CPU p50 off | CPU p50 on | CPU p95 off | CPU p95 on | Interval p50 off / on | Frames off | Frames on | Mean damage on |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle | 227.9 / 225.9 | 7.5 / 5.5 | 2.87 | 1.63 | 3.32 | 2.48 | 16.67 / 16.67 | 348 | 348 | 0.003 / 0.0015 |
| hover | 227 / 230.9 | 7.1 / 7.1 | 2.7 | 1.6 | 3.33 | 2.31 | 16.67 / 16.67 | 349 | 349 | 0.0031 / 0.0031 |
| drag | 224.7 / 224.8 | 21.7 / 21.7 | 2.79 | 2.12 | 3.11 | 2.6 | 16.67 / 16.67 | 349 | 349 | 0.3886 / 0.3678 |
| genie minimize | 224.8 / 223.4 | 80.1 / 78.7 | 3.42 | 3.02 | 5.44 | 5.74 | 16.67 / 16.67 | 374 | 374 | 0.4256 / 0.4221 |
| wobble | 288.6 / 288.2 | 139.9 / 135.5 | 3.08 | 2.27 | 18.45 | 19.85 | 16.67 / 16.67 | 361 | 357 | 0.2813 / 0.2731 |
| cube | 247.4 / 243.7 | 179.1 / 175 | 2.69 | 2.56 | 3.25 | 3.5 | 16.67 / 16.67 | 481 | 481 | 0.6678 / 0.6678 |
| covered | 223.4 / 227.3 | 5.3 / 5.5 | 2.76 | 1.68 | 3.4 | 1.79 | 16.67 / 16.67 | 348 | 349 | 0.0012 / 0.0012 |
| occlude | 173.8 / 174.2 | 18.8 / 17.5 | 2.97 | 1.65 | 4.96 | 4.4 | 16.67 / 16.67 | 982 | 982 | 0.0501 / 0.0484 |

#### Mail open, browser SwiftShader, dpr 1

| Load | GPU ms/s off | GPU ms/s on | CPU p50 off | CPU p50 on | CPU p95 off | CPU p95 on | Interval p50 off / on | Frames off | Frames on | Mean damage on |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle | 532.1 / 544.6 | 40.9 / 115.7 | 2.98 | 1.59 | 4.46 | 2.62 | 50 / 41.66 | 110 | 152 | 0.0022 / 0.004 |
| hover | 514.6 / 552.5 | 45.5 / 91.9 | 3.33 | 1.64 | 5.59 | 3.23 | 50.01 / 25 | 103 | 175 | 0.0046 / 0.0074 |
| drag | 500.4 / 559.1 | 179.8 / 323 | 2.83 | 2.12 | 4.67 | 4.03 | 50 / 49.99 | 106 | 124 | 0.3907 / 0.4468 |
| genie minimize | 503.8 / 493.9 | 304.5 / 325.2 | 3.51 | 2.91 | 6.22 | 7.18 | 49.99 / 33.33 | 142 | 168 | 0.4025 / 0.4015 |
| wobble | 547.4 / 640 | 126.6 / 308 | 3.3 | 1.95 | 5.25 | 4.57 | 50 / 33.33 | 113 | 161 | 0.0819 / 0.1055 |
| cube | 509.4 / 606.7 | 479.8 / 477.7 | 2.47 | 2.37 | 4.51 | 4.13 | 41.66 / 33.33 | 162 | 183 | 0.6928 / 0.7615 |
| covered | 520.4 / 596.2 | 70.3 / 183 | 2.69 | 1.5 | 3.93 | 2.64 | 50 / 41.66 | 104 | 116 | 0.0012 / 0.0012 |
| occlude | 530.8 / 563.2 | 129.8 / 217 | 2.8 | 1.62 | 6.73 | 6.76 | 50 / 33.33 | 335 | 422 | 0.0621 / 0.0834 |

#### No Mail, browser GPU, dpr 1

| Load | GPU ms/s off | GPU ms/s on | CPU p50 off | CPU p50 on | CPU p95 off | CPU p95 on | Interval p50 off / on | Frames off | Frames on | Mean damage on |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle | 5.8 / 6.4 | 8.9 / 0.2 | 3.5 | 2.95 | 5.6 | 4.57 | 533.31 / 433.32 | 12 | 44 | 0.0372 / 0.0035 |
| hover | 32.8 / 31.5 | 2.3 / 1.9 | 3 | 1.68 | 4.46 | 2.96 | 58.33 / 58.33 | 67 | 63 | 0.0159 / 0.0096 |

#### No Mail, browser GPU, dpr 2

| Load | GPU ms/s off | GPU ms/s on | CPU p50 off | CPU p50 on | CPU p95 off | CPU p95 on | Interval p50 off / on | Frames off | Frames on | Mean damage on |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle | 7.2 / 6.8 | 3.4 / 3.1 | 4.22 | 4.07 | 5.27 | 6.05 | 983.29 / 508.31 | 10 | 14 | 0.1143 / 0.6689 |
| hover | 36.3 / 36.4 | 2.6 / 2 | 3.35 | 1.61 | 5.43 | 3.28 | 58.33 / 66.66 | 58 | 58 | 0.0212 / 0.0101 |

#### No Mail, browser SwiftShader, dpr 1

| Load | GPU ms/s off | GPU ms/s on | CPU p50 off | CPU p50 on | CPU p95 off | CPU p95 on | Interval p50 off / on | Frames off | Frames on | Mean damage on |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle | 40.9 / 21.3 | 26.8 / 16.8 | 4.55 | 4.09 | 5.39 | 5.04 | 999.96 / 516.64 | 6 | 12 | 0.8345 / 0.1356 |
| hover | 297.2 / 173.6 | 31.1 / 10.6 | 3.23 | 1.77 | 4.82 | 3.24 | 66.66 / 58.34 | 60 | 58 | 0.0219 / 0.0099 |

#### Native Metal (Mail open)

| Load | gpuBusy ms/s off | gpuBusy ms/s on | Compose p50 off | Compose p50 on | CPU p50 off | CPU p50 on | CPU p95 off | CPU p95 on | Interval p50 off / on | Frames off | Frames on | Mean damage on |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle | 472.4 / 456.9 | 33.7 / 33.6 | 0.91 | 0.55 | 7.97 | 7.99 | 9.07 | 9.11 | 8.23 / 8.25 | 697 | 698 | 0 / 0 |
| hover | 465.5 / 456.9 | 35.1 / 35.1 | 0.96 | 0.55 | 7.93 | 7.97 | 9.01 | 8.86 | 8.27 / 8.32 | 695 | 697 | 0 / 0 |
| drag | 465.4 / 454.3 | 152.6 / 153.4 | 0.92 | 0.56 | 7.91 | 7.98 | 9.01 | 9.03 | 8.26 / 8.31 | 697 | 695 | 0.28 / 0.28 |
| genie minimize | 447.8 / 445.8 | 230.6 / 231.2 | 1.11 | 1.27 | 8.06 | 7.99 | 9.03 | 9.02 | 8.36 / 8.28 | 745 | 743 | 0.48 / 0.48 |
| wobble | 426.3 / 411.3 | 104.1 / 106.4 | 0.94 | 0.55 | 8.05 | 8.02 | 18.45 | 9.77 | 8.43 / 8.43 | 650 | 716 | 0.18 / 0.18 |
| cube | 422.8 / 407.3 | 270.2 / 273.5 | 0.81 | 0.79 | 8.04 | 7.94 | 9.03 | 9.07 | 8.31 / 8.23 | 958 | 956 | 0.63 / 0.63 |
| covered | 442.6 / 444.2 | 33.6 / 33.3 | 0.91 | 0.55 | 7.95 | 7.91 | 9.04 | 9.11 | 8.23 / 8.16 | 696 | 697 | 0 / 0 |
| occlude | 458.2 / 445.2 | 58 / 59.6 | 0.92 | 0.55 | 7.96 | 7.95 | 9.09 | 9.09 | 8.25 / 8.23 | 1956 | 1951 | 0.04 / 0.04 |
ENV {('gpu1', 'mail'): ('ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)', 1), ('gpu1', 'nomail'): ('ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)', 1), ('gpu2', 'mail'): ('ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)', 2), ('gpu2', 'nomail'): ('ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)', 2), ('swift', 'mail'): ('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)', 1), ('swift', 'nomail'): ('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)', 1), ('native', 'mail'): ('Apple M1 Pro (Metal)', 2)}

### Notes on the numbers

- **Browser CPU falls too.** Mail-open idle frame total p50 2.7 to 1.5 ms
  (dpr 1), 2.9 to 1.6 ms (dpr 2); native compose p50 0.91 to 0.55 ms. The
  Task 8 hover p95 CPU gain (-30 to -36% at dpr 1) holds (3.55 to 2.31 ms
  here). The p95 columns of genie, wobble and the cube move little: their
  slow frames are the effect's own mesh work, which the damage does not cut.
- **Dpr 2 wobble still costs 138 ms/s** (the dpr-1 figure is 12) and its p95
  CPU total is 18-20 ms in both arms: a dpr-2 frame spike that predates the
  feature and that damage does not touch. Not investigated.
- **The covered load shows no win from opaque regions** (Task 12): with
  Mail's tray dot above every window, the dot's rect is damaged each frame in
  both arms of Task 12's A/B. The gain here is output damage itself.
- **No-Mail idle is noise.** An idle desktop draws 6-75 frames in 5 s (the
  clock, settling frames), so its GPU ms/s is whichever few frames land: dpr
  1 off 5.8 / 6.4, on 8.9 / 0.2. One on-run drew 75 frames (interval p50
  16.7 ms) that the other did not, cause not investigated; mean damage in
  these loads is 0.04-0.83 because a direct window with no current extent
  reports unknown bounds and goes full (the follow-up listed in
  `docs/skia-output-damage.md`). No-Mail hover is the informative no-Mail
  row: dpr 1 32 to 2.1 ms/s (-93%), dpr 2 36 to 2.3 (-94%), SwiftShader 235
  to 21 (-91%, software raster).
- **SwiftShader**: every load gets cheaper, and the frame rate rises with
  it (idle 110 to 152 frames in 5 s, hover 103 to 175), because the CPU
  rasterizer has less to do. The cube and genie cut least, as on the GPU.
- **Native `duration` does not move** (about 8 ms in every row): it includes
  display pacing. Compose and gpuBusy are the native costs.

### Correctness over this feature's life

Not re-run for this scorecard beyond what each task recorded: the verify
oracle (every clipped frame against a full compose of the same state) read 0
mismatches at dpr 1, 1.5 and 2 and natively for every task's loads, and the
present checks read 0 differing pixels (Tasks 8-12). The final gates are in
the task report.

### Reproduce

```sh
# Browser (dev server: bun run dev -- --port 5391 --strictPort). Do not edit any
# file in the repo while it runs: Vite reloads the page and the run dies with
# "Inspected target navigated or closed".
S=od; bunx agent-browser --session $S --args "--no-sandbox" open about:blank   # SwiftShader: --args "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader"
bunx agent-browser --session $S set viewport 1440 900          # dpr 2: set viewport 1440 900 2
bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$(bunx agent-browser --session $S get cdp-url)" \
  --url "http://127.0.0.1:5391/?user=Eric&saver=0&welcome=0&renderer=skia" --skip wrench --gpu \
  --loads idle,hover,drag,minimize,wobble,cube,covered,occlude --load-ms 5000 \
  --local yore.skia.outputDamage=0 --out off.json      # arm on: yore.skia.outputDamage=1
# no Mail: --skip wrench,mail --loads idle,hover

# Native (build: bun scripts/native/build-skia-ffi.mjs --cache <skia cache> --sdl <SDL install> --output <dir>)
for arm in off on; do   # interleave; off sets YORE_SKIA_OUTPUT_DAMAGE=0
  bun scripts/perf/skia-output-damage-native-baseline.ts --library <libyore-skia.dylib> --skip wrench \
    --loads idle,hover,drag,minimize,wobble,cube,covered,occlude --load-ms 5000 --out native-$arm.json
done
```
