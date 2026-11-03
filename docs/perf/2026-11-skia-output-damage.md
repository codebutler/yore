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
Before = this branch at 5dedcbd (Task 2), after = this commit, two runs.
Frame total (`duration`) and compose, p50 / p95 ms; interval 16.67 / 16.67
in every row (the attention dot is a real animation, so the desktop still
draws each display frame).

| Load | Total before | Total after | Compose before | Compose after |
| --- | --- | --- | --- | --- |
| hover | 3.56 / 4.28 | 2.70 / 3.61 and 2.50 / 3.73 | 2.38 / 3.05 | 1.46 / 2.22 and 1.36 / 2.31 |
| idle | 3.59 / 3.87 | 2.90 / 4.19 and 2.60 / 3.35 | 2.33 / 2.52 | 1.53 / 2.44 and 1.39 / 1.96 |
| drag | 4.88 / 5.42 | 4.23 / 5.57 and 4.18 / 4.73 | 3.45 / 3.82 | 2.72 / 3.72 and 2.69 / 3.03 |

About 0.9 ms of compose per frame at p50 (the Task 2 estimate was about 2 ms).
One shared machine, runs not interleaved: read the p95 cells as noisy.

With `--paint-trace --damage-verify` (timings not used): the taskbar
(`#505 surface 1440x28`) is `reused` with `animating extents: 1` on 240 of
240 hover frames, 224 idle and 225 drag; the rest are its records and
`direct:motion` (14 frames idle and drag, `#539 box [brightness]`, a widget
motion in the taskbar, Task 3's other cause). No load shows
`direct:painter-animating`. Damage verify: 996 display-list checks and 66
window checks over the three loads, 0 differing. Native is unchanged: its
display-list roots stay `direct:caching-off` until the host binds a
PictureRecorder (Task 3b).
