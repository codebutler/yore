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
