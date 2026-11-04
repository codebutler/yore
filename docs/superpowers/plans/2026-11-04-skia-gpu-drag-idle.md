# Skia GPU Time, Window Drag and Idle Redraw Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure the GPU half of a Skia desktop frame, then remove the two remaining measured costs: a dragged window re-recording its whole content every frame, and a looping animation keeping the whole desktop redrawing at the display rate.

**Architecture:** Three changes, in order:
1. **GPU-time instruments.**
   - Natively, one marker command buffer is committed before Skia's flush and the present buffer after it, on the same in-order `MTLCommandQueue`, so the GPU span of a frame is measurable.
   - In the browser, GPU work is taken from Chrome's own trace over CDP, or from `EXT_disjoint_timer_query_webgl2` if the cross-origin-isolated page exposes it.
2. **Window drag.** Diagnose why a moving window's raster reports `changed: origin`, then fix it generically so a move reuses the raster.
3. **Idle redraw.** Attribute every idle frame, measure the GPU cost of an animating idle desktop, and fix only what the evidence shows is waste.

**Tech Stack:** TypeScript, CanvasKit, the native Metal host (`sdk/platform/native/skia/metal.mm`, `ffi.ts`), agent-browser and raw CDP.

**Spec:** No separate spec. This plan argues from `docs/perf/2026-11-skia-output-damage.md` (all sections, especially "Frame cost Task 3d" and "Frame cost Task 4").

## Background (measured 2026-11-03, after #2224/#2228)

- **Native Metal, full set, M1 Pro, scale 2:**
  - idle: interval 8.2 ms (display-paced at 120 Hz), compose 1.04 ms;
  - drag: interval ~11.1 ms, compose ~6.1 ms. The dragged window re-records on `changed: origin` every frame, at dpr 1 and dpr 2 alike.
- **The original native `gpuMs` was removed.** Skia's own command buffers are not reachable, and Ganesh has no Metal GPU timer.
- **The remaining native pacing measure is `gpuLatencyMs`:** commit to `GPUEndTime` of the present buffer.
  - `metal.mm:365` creates one queue, and Skia's backend context uses the same queue (`:372`). Command buffers on one queue execute in commit order.
- **Window raster origin:** `skia-renderer.ts` computes `origin = floor((left + rect.left − 16) × scale)/scale − left` (`:1928-1932` at the time of the first survey). The picture inputs include it, so a change in the window's sub-pixel phase forces a re-record.
- **Idle, browser no-Mail:** 27 frames per 5.8 s now against 16 at baseline. This is unattributed.
- **Idle, with Mail:** the taskbar's 6×6 attention dot (`attentionPulse(1400)`) keeps the desktop drawing at the display rate. Each frame now reuses every picture and repaints only the dot's extent.

## Global Constraints

- **Instrument before theorizing** (CLAUDE.md, `.claude/rules/freeze-diagnosis.md`). Every cause names the measurement that shows it, and every number records renderer, dpr and core count. Debug flags stay in the tree (`localStorage["yore.skia.<thing>Debug"]="1"`, a `[skia-<thing>]` log prefix, `dump()` globals). A GPU measurement must state what it includes and what it excludes.
- **Never present pixels that differ from direct painting.** Use `yore.skia.damageVerify`, and on native the baseline script's `--pixel-check`.
- **Nothing below the app may detect a specific app or window.** Renderer-boundary rules apply (`.claude/rules/platform-layering.md`).
- **Window placement policy belongs to the window system, not the renderer.** If the fix for (2) snaps window positions, it changes the window system's geometry policy and says so; it must not quietly round inside the painter.
- **Tests:** CPU CanvasKit with the `fonts/gf-22.woff2` face. Run the targeted `bun test` files plus `bun run lint && bun run format:check && bun run typecheck`.
- **Measurement scripts:** `scripts/perf/skia-output-damage-baseline.mjs` (browser) and `scripts/perf/skia-output-damage-native-baseline.ts` (native). Record results in `docs/perf/2026-11-skia-output-damage.md`.

## Review Focus

1. **A window dragged at fractional device positions** (dpr 1.5, or trackpad deltas). It must stay pixel-identical to direct painting, with no blur from resampling a raster at a sub-pixel offset. Test in Task 2.
2. **A window whose content changes while it is being dragged** (a clock, a progress bar). Content damage still repaints inside the reused raster. Test in Task 2.
3. **GPU timing under backpressure** (two frames in flight). The marker-to-present span must not count time the GPU spent idle waiting on the CPU, or that gap must be reported separately. Test in Task 1.
4. **An idle desktop with an animation and a window open.** Only the animation's region costs anything, if Task 3 reaches a fix. Test in Task 3.

---

### Task 1: GPU-time instruments

**Files:**
- Modify: `sdk/platform/native/skia/metal.mm`, `sdk/platform/native/skia/ffi.ts`, `scripts/perf/skia-output-damage-native-baseline.ts`, `scripts/perf/skia-output-damage-baseline.mjs`
- Test: `sdk/platform/native/skia/ffi.test.ts` (darwin arm64, skipped with a printed reason elsewhere)

**Interfaces:**
- **Native.** `ys_frame_acquire` commits an empty marker command buffer on `host->queue` before Skia draws, recording `GPUStartTime` and `GPUEndTime` in a completed handler. Then `poll()` reports:
  - `gpuFrameMs`: present-buffer `GPUEndTime` minus marker `GPUStartTime`, for the last completed frame;
  - `gpuIdleGapMs`: any gap between the marker's `GPUEndTime` and the next command buffer's `GPUStartTime` that the GPU spent waiting. Report it if Metal exposes it; otherwise name the limitation.
- **Browser.** `scripts/perf/skia-output-damage-baseline.mjs --gpu` records a CDP trace with the GPU categories (`disabled-by-default-gpu.service`, `gpu`, `viz`) during each load. Per frame it reports the GPU-process task time attributable to the page (for example `GLES2DecoderImpl`/`RasterDecoder` and `Display::DrawAndSwap` durations), and documents the attribution.
  - First check whether `EXT_disjoint_timer_query_webgl2` is exposed on the cross-origin-isolated page. If it is, add a timer query around the frame instead, flag-gated under `yore.skia.gpuTimerDebug`, and prefer it.

- [ ] **Step 1: Write the failing tests.**
  - `native poll reports gpuFrameMs > 0 after a drawn frame`
  - `gpuFrameMs of a heavier frame exceeds a trivial frame's` (draw 200 full-surface rects against 1)
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Measure** (Review Focus 3):
  - native full set, idle/hover/drag: GPU p50/p95;
  - browser full set dpr 1 and dpr 2, idle/hover/drag: GPU per frame.

  Record a "GPU time" section with what each number includes.
- [ ] **Step 4: Commit.** `perf(skia): measure GPU time per frame (native marker span, browser trace)`

### Task 2: A dragged window reuses its raster

**Files:** the cause decides them. Expected:
- `sdk/platform/renderer/skia-renderer.ts` (window `origin` and picture inputs)
- possibly the window system's geometry (`sdk/platform/window*`, `sdk/system/windows/`)
- tests beside the change

- [ ] **Step 1: Diagnose with the paint trace** (`yore.skia.paintTraceDebug`), at dpr 1 and dpr 2, on a window drag. Log `left`, `top`, `scale`, the computed `origin`, and the inputs that changed, per frame. Name exactly why the phase changes: fractional pointer deltas, fractional authored positions, or the origin formula itself. Write it into the perf doc ("Drag diagnosis").
- [ ] **Step 2: Write the failing tests:**
  - `moving a window by whole device pixels reuses its raster`
  - `a window moved while its content changes repaints only the content damage`
  - `drag at dpr 1.5 stays pixel-identical to direct painting` (Review Focus 1, 2)
- [ ] **Step 3: Fix the cause generically.** Pick the fix that keeps pixels identical:
  - a raster reused at the same device-pixel phase;
  - or window positions that stay on the device-pixel grid. That is a window-system policy, consistent with CLAUDE.md's "Desktop is a 10px cell grid"; say which.

  Never resample a raster at a sub-pixel offset.
- [ ] **Step 4: Measure** native and browser drag: interval, compose and GPU (Task 1), before and after.
- [ ] **Step 5: Commit.** `perf(skia): dragged windows reuse their raster`

### Task 3: Idle redraw: attribute, measure, fix only proven waste

**Files:** decided by the diagnosis. Perf doc section "Idle redraw".

- [ ] **Step 1: Attribute every idle frame.** Use `noteFrameCause` in the browser (no-Mail and with Mail, dpr 1, 30 s each) and natively. Explain 27 against 16, and say whether it is a regression from #2224/#2228 by checking out `fb0d7ddb0^` and re-measuring the same way.
- [ ] **Step 2: Measure the GPU and CPU cost per idle animating frame** with Task 1's instruments.
- [ ] **Step 3: Fix what is waste.** If a regression or a no-change frame is found, fix it generically with a failing test first (Review Focus 4). If the remaining cost is a real animation drawn at the display rate, do not change animation pacing. Pacing is a product decision: write the options and their measured savings into the perf doc for Eric.
- [ ] **Step 4: Commit.** `perf(skia): idle redraw attributed (and <fix> if any)`

### Task 4: Wrap-up

- [ ] **Step 1: Write the numbers into the perf doc.** Re-run the full scorecard, now including GPU time.
- [ ] **Step 2: Extend the session blog post** (`blog/2026-11-03-the-plan-we-paused.md`).
- [ ] **Step 3: Run the gates and open a PR.**
