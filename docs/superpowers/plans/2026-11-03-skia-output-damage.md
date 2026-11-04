# Skia Output Damage Implementation Plan

> **Status (2026-11-04): done.** Tasks 1-13 shipped: the browser (PR #2252), native Metal (PR #2255), window effects, non-window roots,
> opaque regions, a cleanup batch of review minors, and the final scorecard. Numbers, method and reproduce commands:
> `docs/perf/2026-11-skia-output-damage.md` (last section, "Output damage Task 13"); how it works, the full-damage triggers, the flags and
> the rule for new roots: `docs/skia-output-damage.md`, which also lists the follow-ups (deferred minors and known gaps).
> Task 2's ceiling spike said NO-GO as written; the frame-cost and GPU-time work that followed changed the value (GPU, not CPU, was the
> cost) and the plan resumed at Task 3 against current code. The sections below are the plan as written, with each task's
> **Amendments (2026-11-04)** block; they win over the older line numbers.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each Skia desktop frame repaints and presents only the screen area that changed, the way a Wayland compositor does, on every host: browser WebGL, browser software, native Metal, native headless/recording, and static-frame hosts.

**Architecture:**
- Copy the wlroots scene-graph model.
- Each frame has two phases:
  1. **Prepare.** Every root brings its own cache up to date off screen and reports its *content damage* in desktop coordinates. The compositor diffs each root's *presentation record* (bounds, opacity, stacking key, visibility) against the last frame. Together these give *output damage*.
  2. **Compose.** `drawSurface` clears and blits only inside that region. The host presents only that region where it can.
- Every host's surface keeps its contents from frame to frame, or reports that it does not: buffer age is 1 or 0. No damage ring is needed (see Design notes).
- When a change's bounds are unknown, the whole output is damaged. A missed damage is a visual bug; an over-damage is only slower.

**Tech Stack:** TypeScript (no build step), CanvasKit (vendored, `vendor/canvaskit/`), bun:test with the CPU CanvasKit build, the Objective-C++ Metal host (`sdk/platform/native/skia/metal.mm`, bun:ffi), agent-browser.

**Spec:** This plan carries its own design; the session that produced it had no separate spec. It was reviewed once (Fable, 2026-11-03), and every finding is folded in below. How Wayland does this, for background:
- A client attaches a buffer, declares damage with `wl_surface.damage_buffer`, and commits.
- The compositor turns surface damage into output damage, adding damage for moves, restacks, map/unmap, opacity changes and the software cursor (wlroots `wlr_scene` and `wlr_damage_ring`).
- It reads the back buffer's age (`EGL_EXT_buffer_age`) and scissors rendering to the damaged region.
- It skips content behind opaque regions (`wl_surface.set_opaque_region`) and subtracts those regions from the damage it paints for the roots below them.
- It presents with damage (`eglSwapBuffersWithDamage`, KMS `FB_DAMAGE_CLIPS`).
- Weston's debug repaint mode and `WLR_SCENE_DEBUG_DAMAGE=highlight` tint each damaged region so it can be seen.

## Design notes

- **No damage ring.** wlroots keeps a ring because a client's swapchain hands back buffers of age 2–3. Here, every host's output is one surface the compositor owns, and it keeps its contents:
  - the browser WebGL backing (never shown in the document, so it is never cleared by compositing)
  - the CPU software surface
  - static `frame:` targets
  - the persistent Metal texture (Task 9)

  So age is 1, or 0 right after the surface is created. Per-drawable ages on Metal were considered and rejected: CAMetalLayer makes no promise about what a reused drawable contains, so guessing its age can show stale pixels, which breaks Global Constraint 1.
- **Prepare before compose.** The clip must be known before compose, but today a window's damage is decided *inside* `paintCached` (`skia-renderer.ts:1943-2273`), and `#repaintDamage` (`:2281`) works out the damage and paints it in one step. So window roots split into:
  - `prepare()`: runs the existing decision tree, updates the off-screen `#pictureBacking`, and returns the damage.
  - `blit()`: compose-time, `#drawCachedPicture` only, under the clip.

  `framePatchDamage()` and `#preparedFrameDamage` (`:1646`, `:1681`) already prototype this seam; extend them rather than delete them.

## Background: what exists today (verified 2026-11-03)

- `SkiaWidgetRenderer.#drawSurface` (`sdk/platform/renderer/skia-renderer.ts:4918`) runs `compose()`, which does `canvas.clear(palette.background)` over the whole surface. It then paints every visible tree, either via `paint(tree, canvas)` → `tree.paintCached()`, or via `effects.paint(...)` when window effects are installed. Then it flushes (`:5157`), delivers worker frame callbacks for trees in the `presented` set (`:5178`; a tree hidden behind an effect snapshot re-invalidates itself, `:5182-5188`), and calls `videos.presented()` (`:5167`).
- **Window roots** (`application-window`) keep a cached raster (`#pictureBacking`) with a 16 px shadow gutter (`:1928-1932`).
  - They repaint changed nodes inside that raster (`#repaintDamage`).
  - Those damage rects are window-layout CSS px, without `tree.left/top`.
  - The inactive opacity (0.92) is applied when the raster is blitted (`#drawCachedPicture`, `:2506`), not baked into it.
- **Every other root** (taskbar, desktop icons, blueprint, vignette at z1800 covering the whole screen, popovers, tooltips, drag ghosts, modal dim, saver) replays an unbounded display list (`#paintDisplayList`, `:2425`). `invalidateNode` on such a root becomes a full `invalidate()` (`:1240`).
- **The frame-end drain** (`:5034-5155`) runs after compose and mutates tree state: it flushes, re-runs pointer presentation and may change geometry (`:5081-5089`). It is gated by a cost estimate against a 16.7 ms budget (`:5049-5052`, `#framePatchCosts`) and by `SkiaWindowEffects.canRepaintRegion` (`skia-window-effects.ts:98`). It recomposites a region with a 4 px or 40 px margin (`:5104`, `:5128`).
- **`skia-desktop-environment.ts`:**
  - `performFrame` (`:696`) runs `acquireFrame(geometry)` → `drawSurface` → `desktopEffects.paint` (the cube, which snapshots the whole surface) → `postDraw` → `present()` → `release()`. It always presents.
  - `invalidate` (`:408`) is one desktop-wide flag.
  - Roots are ordered by `currentTrees()` (`:357-366`): z, then mount order.
  - The surface's capacity may exceed its geometry (`:174-178`). Compose uses `surface.width() / scale` (`:5019`), and today's full clear covers the slack strip.
- **Browser** (`dom/canvas-presentation.ts`):
  - The WebGL backing keeps its contents (it is never shown in the document). `present()` (`:137`) does a full `clearRect` + `drawImage` into the visible 2D canvas.
  - The software fallback is `MakeSWCanvasSurface`. Its runtime `Surface.prototype.flush(dirtyRect?)` (`vendor/canvaskit/canvaskit.cjs:10-11`) does `putImageData` of just that rect; `flush()` with no argument is a full `putImageData`. `canvaskit.d.cts:3065` types it as `flush(): void`. The dirty rect is ignored for GL surfaces.
  - `browser-skia-desktop.ts:478` flushes again inside `present()`.
  - On every resize the presentation is re-created (`:792-796`).
- **Native Metal:**
  - `ys_frame_acquire` (`metal.mm:467`) wraps a fresh `[layer nextDrawable]` each frame. `ys_frame_present` (`:513`) presents it.
  - The layer is `framebufferOnly = NO` and BGRA8Unorm (`:360-361`).
  - The TS bridge is `sdk/platform/native/skia/ffi.ts:1692-1735`, wired in `scripts/native/desktop.ts:702-794`.
  - Screenshot and capture use a pre-present `makeImageSnapshot` or read back the full drawable (`desktop.ts:723-752`, `:836-866`).
- **Headless and recording:** `scripts/native/headless-window.ts:111-140` reuses one CPU raster but paints `overlay?.(canvas)` onto it inside `present()`. `scripts/native/record-desktop.ts:238-241` installs the cursor there.
- **Other `drawSurface` boolean consumers:**
  - `canvas-ui-environment.ts:130,232`
  - `draw(tree)` (`skia-renderer.ts:4898`)
  - `scripts/renderer/benchmark.ts:200`
- **Debug flags already in use:**
  - `yore.skia.damageDebug` and `yore.skia.damageVerify` (per-window raster, `skia-picture-debug.ts`)
  - `yore.skia.performance` (`yoreSkiaPerformance`)

## Global Constraints

- **Never present pixels that differ from a full recomposite of the same state.** When a change's bounds are unknown, damage the whole output. A host that cannot prove it kept its contents reports `bufferAge: 0`.
- **Renderer-boundary rules** (`.claude/rules/platform-layering.md`): nothing below the app branches on an app or window identity. A host without partial present keeps working and never reaches for browser APIs on native.
- **Do not hand-edit `vendor/<name>/`.** CanvasKit's existing `flush(dirtyRect)` is typed by the renderer's own `SkiaSurface` (`skia-api.ts`); no augmentation of the vendor types is needed (ruling R12).
- **Tests:**
  - Pure logic imports cleanly headless and is tested with `bun test`.
  - Renderer behaviour is tested on the CPU CanvasKit build with the `fonts/gf-22.woff2` face, the way `skia-hover-invalidate.test.ts` does it.
  - Every pixel test compares against a fresh full compose of the same state.
- **Debug flags:**
  - `localStorage["yore.skia.outputDamageDebug"]="1"` tints damaged regions.
  - `localStorage["yore.skia.outputDamageVerify"]="1"` runs the pixel oracle.
  - Log prefix `[skia-output-damage]`.
  - Global `yoreOutputDamage.dump()`.
  - The flags stay in the tree.
- **Constants** (exported from `sdk/platform/renderer/output-damage.ts`):
  - `OUTPUT_DAMAGE_MAX_RECTS = 8`
  - `OUTPUT_DAMAGE_FULL_FRACTION = 0.5`: a union covering more than half the output becomes full.
  - `OUTPUT_DAMAGE_AA_OUTSET = 1`: device px, added after rounding outward.
- **Device rects clamp to the surface's real size** (`surface.width()`/`height()`), not to geometry × scale. A full frame clears the whole surface, including the slack strip.
- **Window bounds include the 16 px gutter.** Export `WINDOW_PICTURE_GUTTER` from a leaf module and replace every literal 16: renderer `:2148-2158` and `:3018`, and `skia-window-effects.ts:249-252`, `:402-405`, `:530-531`.
- **A runtime kill switch:** `localStorage["yore.skia.outputDamage"]="0"` (browser) and `YORE_SKIA_OUTPUT_DAMAGE=0` (native) force age 0 / full frames. Every A/B uses it, so no scratch branch is needed.
- **The visible browser canvas is only ever written with `clearRect(r)` followed by `drawImage(..., r)`**, so the result is correct whatever the backing's alpha is.
- **CI gates before every push:** `bun run lint && bun run format:check && bun run typecheck`, plus the `bun test` files each task names. Do not run the full suite locally; the host is shared.
- **Native Metal tasks build only on macOS arm64** (`scripts/native/build-skia-ffi.mjs`).

## Review Focus

1. **A translucent inactive window (0.92) over content that changes beneath it.** The region must recomposite both roots, so the change shows through without double blending. Test in Task 6.
2. **A shadow or gutter overhang after a move, or after a close.** No stale trail may be left. Tests in Tasks 4 and 6 move a window 37 px, then close it.
3. **Fractional scale (1.5) and odd offsets.** Drags now land on whole device pixels, so exercise this through `#moveFrame` eased motion and dpr-1.5 placement. No seam or antialiasing fringe at damage edges. Test in Task 6, run at scale 1.5.
4. **Age 0 must give a full frame:** first frame, resize, DPR change, WebGL context restore, `replaceFrameTarget`, or a host overlay such as the recording cursor. Tests in Tasks 7, 8 and 9.
5. **A root removed or added in the same frame as another change** (a popover opening or closing while hover moves). Only the affected roots may be damaged, never the whole stack. Tests in Task 3 (pure) and Task 6 (pixels).


6. **A reused display list repainting its animating extents inside a compose clip** (the Mail dot). The nested Difference/Intersect clips must intersect correctly with the region clip. Test in Task 4 and Task 6.
7. **A root not blitted this frame keeps its picture through the budget's generation.** Another root's `reserve` must not evict it mid-frame. Test in Task 4.
8. **A window rolling up** (shade). The cut edge moves while the content is reused. Test in Task 3 and Task 6.
9. **The verify oracle with a pinned painter clock.** With Mail open, every frame animates. Test in Task 6.
10. **Capture or screenshot on a frame with empty damage.** It still returns the full frame. Test in Task 7.
---

### Task 1: Instruments and baseline

**Files:**
- Modify: `sdk/platform/renderer/skia-performance.ts`, `sdk/platform/native/skia/metal.mm` (present latency), `sdk/platform/native/skia/ffi.ts` (expose it through `poll()`)
- Create: `docs/perf/2026-11-skia-output-damage.md`
- Test: `sdk/platform/renderer/skia-performance.test.ts`

**Interfaces:**
- Produces:
  - `SkiaFrameSample.damage?: { readonly rects: number; readonly fraction: number; readonly bufferAge: number }`
  - `noteSkiaDamage(rects: number, fraction: number, bufferAge: number): void`. A no-op outside a frame, like `noteSkiaPhase`.
  - `SkiaFrameSample.interval?: number`, the time from one scheduler callback to the next.
  - Native `poll()` gains `gpuLatencyMs`: commit to `GPUEndTime` of the last completed present buffer, a pacing measure. (Superseded 2026-11-04: GPU cost is now measured. Native has `YORE_SKIA_GPU_TIME=1` → `gpuBusyMs`/`gpuFrameMs`/`gpuIdleGapMs` (`metal.mm:185-210`, `:831-839`). The browser has `yore.skia.gpuTimerDebug` → sample `gpuMs`. Native is display-paced, and the GPU is the larger half.)

- [ ] **Step 1: Write the failing test** `a recorded frame carries the noted damage and interval, and copySample copies them`.
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/skia-performance.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the sample fields and the Metal present latency.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Baseline.**
  - Set: open Filer, Text, Calc, Clock, Glyphs, Help, Settings, Tasks, Mail and Wrench with `agentOpen`.
  - Load: hover across the Filer tree for 5 s; idle for 5 s; drag a window for 5 s.
  - Browser: run once on a GPU and once on SwiftShader, labelled. Record p50/p95 frame interval, plus `compose` and `present` CPU time as a proxy.
  - Native Metal: record p50/p95 compose CPU time, frame interval and `gpuLatencyMs`.
  - Record renderer, dpr and core count with every number (`.claude/rules/freeze-diagnosis.md` § Discipline).
- [ ] **Step 6: Commit.** `perf(skia): output-damage instruments and baseline`

### Task 2: Ceiling spike and go/no-go

A throwaway A/B to learn the most this plan can win before building it. Nothing from it ships.

- [ ] **Step 1: Build the spike** on a scratch branch. In `#drawSurface`, under `localStorage["yore.skia.ceilingSpike"]="1"`:
  - skip `canvas.clear`;
  - skip painting every tree whose picture inputs are unchanged since the last frame;
  - present only the hovered window's rect (browser copy).

  Wrong pixels are expected.
- [ ] **Step 2: Run the Task 1 load with the spike on and off.** Record per-frame CPU total (`compose` + `present`) and, on native, the frame interval.
- [ ] **Step 3: Decide go/no-go.** Write the numbers and the decision into `docs/perf/2026-11-skia-output-damage.md`. Go if the hover load's p95 per-frame CPU total drops by at least 25% in the browser (GPU, no-Mail and full set), or the native full-set p50 frame interval or compose time drops by at least 25%; otherwise stop and report. (Browser intervals are rAF-quantized and event-driven, so they cannot gate — Ruling R4.) Delete the scratch branch.

### Task 3: Pure output-damage core

**Files:**
- Create: `sdk/platform/renderer/output-damage.ts`
- Test: `sdk/platform/renderer/output-damage.test.ts`

**Interfaces:**
- Produces:
  - `type OutputDamage = { readonly kind: "full" } | { readonly kind: "rects"; readonly rects: readonly Rect[] }`. `Rect` comes from `./types.ts`. `rects: []` means nothing changed.
  - `FULL_DAMAGE`, `NO_DAMAGE`.
  - `isEmpty(d: OutputDamage): boolean`, `bounds(d: OutputDamage): Rect | null`.
  - `toDevice(rect: Rect, scale: number, surface: { width: number; height: number }): Rect | null`: scales from CSS to device pixels, floors left/top, ceils right/bottom, outsets by `OUTPUT_DAMAGE_AA_OUTSET`, and clamps to the surface. Returns null when the result is empty.
  - `unionDamage(a: OutputDamage, b: OutputDamage, area: { width: number; height: number }): OutputDamage`:
    - merges overlapping rects;
    - past `OUTPUT_DAMAGE_MAX_RECTS`, repeatedly merges the pair whose bounding box adds the least area;
    - past `OUTPUT_DAMAGE_FULL_FRACTION` of the area, returns `FULL_DAMAGE`.
  - `regionFor(current: OutputDamage, bufferAge: number): OutputDamage` returns `current` when `bufferAge === 1`, else `FULL_DAMAGE`.
  - `type StackKey = readonly [z: number, mountOrder: number]`. This is the stable key `currentTrees()` already sorts by.
  - `interface RootPresentation { readonly id: number; readonly bounds: Rect | null; readonly opacity: number; readonly stack: StackKey; readonly visible: boolean; readonly content: OutputDamage }`. Rects are in desktop CSS px; `bounds: null` means unbounded.
  - `diffRoots(previous: readonly RootPresentation[], next: readonly RootPresentation[]): OutputDamage` (CSS px). Rules:
    - a root added, removed, shown or hidden damages its bounds;
    - a change in bounds or opacity damages old ∪ new bounds;
    - a pair of roots whose bounds overlap and whose relative stack order flipped damages their intersection;
    - otherwise `content`, clipped to the root's bounds;
    - a change involving null bounds gives `FULL_DAMAGE`.

- [ ] **Step 1: Write the failing tests:**
  - `regionFor age 1 returns current; age 0 and age 2 return full`
  - `union caps at 8 rects with least added area`
  - `union past half the area is full`
  - `toDevice rounds outward at scale 1.5, adds the outset, clamps to the surface`
  - `moved root damages old and new bounds`
  - `opacity-only change damages the root's bounds`
  - `adding a popover damages only the popover, not the roots stacked after it` (Review Focus 5)
  - `removed root plus another root's content change damages both`
  - `raising one window damages only its overlap with windows it passed`
  - `unbounded root that changed is full; unbounded root unchanged is not`
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/output-damage.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The module imports only `./types.ts`.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(skia): pure output-damage core`


**Amendments (2026-11-04):**
- Add a `diffRoots` case for **visually changing bounds with unchanged content**. A rolling-up window reuses its picture but moves its cut each frame (`shadeHeight()` renderer `:814`, `#paintShaded` `:5531-5563`). The cut paint draws the frame bottom translated (`:5555`). Damage = old ∪ new edge band + gutter.
- Test: `roll-up moves only the cut edge`.

### Task 4: Roots prepare off screen, then blit

**Files:**
- Modify: `sdk/platform/renderer/skia-renderer.ts`. This covers `SkiaTree.paintCached`, which is split into `prepare` and `blit`; `framePatchDamage`/`#preparedFrameDamage`, which grow into `prepare`; `#paintDisplayList`; and the `WINDOW_PICTURE_GUTTER` export.
- Test: `sdk/platform/renderer/skia-output-damage-roots.test.ts`

**Interfaces:**
- Consumes: `RootPresentation`, `OutputDamage`, `StackKey` (Task 3).
- Produces, on `SkiaTree`:
  - `prepare(scale: number): OutputDamage` (CSS desktop px). It runs today's decision tree:
    - **reuse:** no damage;
    - **bounded repaint:** `#repaintDamage` into `#pictureBacking`, rects translated by `left/top` (or `effectGeometry`);
    - **re-record:** the root's bounds;
    - **direct-paint root:** its bounds;
    - **held picture:** none, unless the held picture changed;
    - **not-responding overlay changed:** its bounds.

    It draws nothing to the output.
  - `blit(canvas, fullVisibility: boolean): void` draws the root's prepared image or, for a direct-paint root, its live paint, under whatever clip the caller set.
  - `presentation(stack: StackKey): RootPresentation`.
    - Window bounds are the root rect + `WINDOW_PICTURE_GUTTER`, translated. Opacity is the root's `layout.paint.opacity`.
    - Display-list bounds are the union of the root's laid-out paint extents (`paint-extent.ts`), cached per scene/layout revision. They are null when any extent is unknown, when the previous paint is known to have sampled a surface (`#samplesSurfaces`), or when the root paints mirrors.
    - A display-list root's `content` is old ∪ new bounds when it re-records or paints direct, and none on reuse.
  - `paintCached` remains as `prepare` followed by `blit`, for callers that draw a single root.

- [ ] **Step 1: Write the failing tests** (CPU surfaces; one window root and one display-list root):
  - `prepare on hover reports bounded damage and draws nothing to the output`
  - `prepare after a full re-record reports bounds including the 16px gutter`
  - `move by 37px changes presentation bounds by 37px` (Review Focus 2)
  - `inactive window presents opacity 0.92`
  - `display-list re-record reports old ∪ new extent; reuse reports none`
  - `display-list root that sampled a video last frame reports null bounds`
  - `paintCached output is pixel-identical to before the split`
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/skia-output-damage-roots.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the new test file plus `skia-damage-repaint.test.ts`, `skia-composition.test.ts`, `skia-bounded-threaded.test.ts` and `skia-hover-invalidate.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `refactor(skia): roots prepare off screen and blit at compose`


**Amendments (2026-11-04):**
- **Current lines:** `paintCached` `:2001-2577`, `#repaintDamage` `:2580`, `#preparedFrameDamage` `:1159`, `framePatchDamage` `:1762`, `#paintDisplayList` `:2727`, `#drawCachedPicture` `:3072`, `invalidateNode` `:1354`.
- **Map every `paintCached` branch to its damage:**
  - context change → release (`:2036-2040`);
  - held for deferred work or presentation hold (`:2041-2046`);
  - prepared-damage mismatch → release (`:2047-2056`);
  - bulk-layout hold (`:2071-2116`);
  - not laid out yet: draws nothing (`:2141`);
  - direct paint for misses, motion, animating or mirrors (`:2366-2400`);
  - bounded repaint, including a mid-frame atlas re-record (`:2402-2440`);
  - full record, including a budget refusal that paints direct (`:2467-2477`).
- **Direct-painted windows draw unclipped today** (`:2398`). `blit` must clip a direct paint to its gutter box, or its bounds must come from paint extents.
- **Display lists with animating nodes:** a reused list calls `#drawAroundAnimating` (`:2828-2832`, `:2954-3000`).
  - Its content damage per frame is those regions translated by `tree.left/top`, not "none".
  - Its bounds include `animatedPaintExtent` (`paint-extent.ts:293`).
  - Its `blit` is the live culled paint, nested under the compose clip.
  - Direct branches (`:2742-2808`), the sampled surface (`:2861-2873`, null bounds → full) and the budget refusal (`:2876-2883`) report bounds every frame.
  - Test: `reused list with an animating dot reports only the dot's extent`.
- **Budget generation:** `beginFrame()` runs at `:5597-5598`, and the frame's protection comes only from `touch()`/`reserve()`.
  - `prepare()` must touch every picture, atlas page and mask the root will draw, exactly as today's paint does: `#drawCachedPicture` `:3075`, list reuse `:2823-2827`, repaint `:2432`.
  - Test: `an unblitted root's picture survives another root's reserve in the same frame`.
- **`framePatchDamage`:** fold it into `prepare()`, keep the `#preparedFrameDamage` cache, and delete only the drain's recomposite body. This supersedes Task 6 Step 3's "delete `framePatchDamage`".
- **Paint trace:** emit `notePaint`/`#tracePaint`/`noteWindowPicture` and the geometry rows from `prepare()`. Add a compose-side note `blit:skipped outside damage`. The perf scripts' tallies depend on these.

### Task 5: Effects report their output damage

**Files:**
- Modify: `sdk/platform/renderer/skia-window-effects.ts`, `sdk/platform/renderer/skia-desktop-effects.ts`
- Test: `sdk/platform/renderer/skia-window-effects.test.ts` (extend)

**Interfaces:**
- Produces:
  - `SkiaWindowEffects.outputDamage(): OutputDamage` (CSS px):
    - `FULL_DAMAGE` while `animating`, and for exactly one frame after `#finish`;
    - otherwise the bounds of any retained snapshot that `paint()` draws while idle;
    - otherwise `NO_DAMAGE`.
  - `SkiaDesktopEffects.outputDamage()`: full while the cube runs and on its last frame; otherwise none.

- [ ] **Step 1: Read `paint()`** to see what a `#minimized`, `#preparedClose` or close-capture snapshot draws while idle, which is why `canRepaintRegion` checks them today. Record the answer in the commit message.
- [ ] **Step 2: Write the failing tests:**
  - `idle effects with a genie-minimized window report no damage` (or that snapshot's bounds, per Step 1)
  - `a running genie reports full`
  - `the frame after a run finishes reports full exactly once`
  - `cube reports full while running and once after`
- [ ] **Step 3: Run them.** Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run them again.** Expected: PASS.
- [ ] **Step 6: Commit.** `feat(skia): effects report output damage`


**Amendments (2026-11-04):**
- `effects.paint()` changes roots mid-compose: it starts runs, lays out morphs (`skia-window-effects.ts:410-447`), steps wobbles, and takes captures through `#capture` (`:241-269`).
- `outputDamage()` before compose counts queued runs (`animating`, `:110`) and pending `#closeCaptures` as full.
- Captured roots must be blittable even when they lie outside R1. `canRepaintRegion` is now at `:114`.
- Task 10's CPU-known bounds mostly appear only inside `paint()`. Plan for a damage report taken after the effects paint (R1 ∪ effects), or keep those runs full.

### Task 6: Clipped composition

**Files:**
- Modify: `sdk/platform/renderer/skia-renderer.ts` (`drawSurface`/`#drawSurface`, the frame-end drain, `draw(tree)`), `sdk/platform/renderer/dom/canvas-ui-environment.ts`, `scripts/renderer/benchmark.ts`
- Create: `sdk/platform/renderer/output-damage-debug.ts`
- Test: `sdk/platform/renderer/skia-output-damage-compose.test.ts`

**Interfaces:**
- Consumes: Tasks 3–5.
- Produces:
  - `drawSurface(target, trees, effects?, frame?: { readonly bufferAge: 0 | 1 }): { readonly drawn: boolean; readonly damage: OutputDamage }`. `damage` is in device px and is what this frame changed on the surface. With `frame` omitted, the age is 0, which is today's behaviour. Every boolean caller moves to `.drawn`.
  - The renderer keeps the last frame's `RootPresentation[]` and the last frame's tint rects.
  - `installOutputDamageDebug()` sets `globalThis.yoreOutputDamage = { dump(), frames() }`.
  - `outputDamageDebug(): { tint: boolean; verify: boolean }`.

**Frame order:**
1. Observation, unchanged. A retired root still returns `drawn: false` before anything is painted.
2. For every visible root, in stack order, call `prepare(scale)`. Then compute:
   `R1 = regionFor(diffRoots(prev, next) ∪ content ∪ effects.outputDamage() ∪ last frame's tint rects, age)`
   Convert it with `toDevice` and clamp it to the surface.
3. If `R1` is empty, skip compose and the flush. Still run `#deliverWorkerFrames` and `videos.presented()`, with every visible root counted as presented (it is on screen, unchanged).
4. Otherwise build one `Path` from the rects and `clipPath` it (intersect, no antialiasing). Inside the clip:
   - `drawColor(background, Src)`;
   - `blit` every root whose bounds (or null) meet `R1`, in order;
   - effects paint under the same clip.

   Roots outside `R1` still count as presented.
5. **Frame-end drain.** Keep the cost estimate and the 16.7 ms budget gate (`#framePatchCosts`). The drained trees `prepare` again, giving `R2`, which includes old ∪ new bounds for any geometry change.
   - If `R2` is not empty, clear and recomposite inside `R2` with the same routine.
   - Frame damage = `R1 ∪ R2`.
   - Delete the old drain recomposite body, `framePatchDamage` and `canRepaintRegion`, with every reference.
6. Flush once with the bounding box of the frame damage: `surface.flush([l, t, r, b])`. For GL surfaces the rect is ignored; for software surfaces it limits `putImageData`.
7. **Verify** (when on): compose the full frame into a same-size scratch surface and compare. On a mismatch, log `[skia-output-damage] mismatch {rect, roots}`, copy the scratch image onto the surface, and return `FULL_DAMAGE`.
8. **Tint** (when on): fill each damage rect with translucent accent after step 6's content, then add those rects to the next frame's damage so the tint is repainted away.

- [ ] **Step 1: Write the failing pixel tests.** Use CPU surfaces at scale 1 and 1.5. Each test draws a full frame, changes state, draws at age 1, and asserts pixel equality with a fresh full compose:
  - `hover inside one window`
  - `translucent inactive window over a changing window beneath it` (Review Focus 1)
  - `window moved 37px then closed leaves no shadow trail` (Review Focus 2)
  - `scale 1.5 hover leaves no seam` (Review Focus 3)
  - `popover opened and closed while hover changes elsewhere` (Review Focus 5)
  - `vignette above every window stays correct`
  - `drained worker patch that moves its window repaints R1 ∪ R2`
  - `surface larger than geometry: full frame clears the slack strip`
  - `empty damage presents nothing and still delivers worker frames`
  - `tint rects are repainted away on the next frame`
  - `frame without a bufferAge is identical to today`
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/skia-output-damage-compose.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the new test file plus `skia-damage-repaint.test.ts`, `skia-composition.test.ts`, `skia-bounded-threaded.test.ts`, `skia-desktop-environment.test.ts`, `skia-hover-invalidate.test.ts` and `bun scripts/renderer/benchmark.ts --help`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(skia): composite only inside the output damage`


**Amendments (2026-11-04):**
- **Step 3 is superseded:** do not delete `framePatchDamage`/`#preparedFrameDamage`. Task 4 folds them into `prepare()`. Delete only the drain's recomposite body and `canRepaintRegion`.
- **Current lines:** `#drawSurface` `:5586`, compose `:5679-5694`, drain `:5701-5829`, drain gate `:5724`, drain margins `:5775` (overlap test `:5800-5807`), flush `:5831`, worker frames `:5837`, re-invalidate `:5853-5860`, `videos.presented` `:5838-5839`, `draw(tree)` `:5523`.
- **Other `drawSurface`/`draw` consumers:** the environment (`skia-desktop-environment.ts:785`) and the scripts `bench-window-budget.ts`, `render-calc.mjs`, `sheet-scroll-benchmark.ts` and the native calc scripts.
- **`presentedCanvases`** is filled by sampling (`:3242`), so a re-record in `prepare()` earns its worker callback; keep that.
- **The verify oracle pins the painter clock** (`#pinnedNow`, as `#verifyAroundAnimating` does, `:3027-3029`).
  - Separate `[skia-output-damage]` mismatches from the known pre-existing `[skia-damage]` right-edge column at dpr 1.5.
- **The drain's R2 budget follows the display period** (8.3 ms at 120 Hz natively), not a fixed 16.7 ms.

### Task 7: Desktop environment: buffer age and full-damage triggers

**Files:**
- Modify: `sdk/platform/renderer/skia-desktop-environment.ts`
- Test: `sdk/platform/renderer/skia-desktop-environment.test.ts` (extend)

**Interfaces:**
- Consumes: `drawSurface(..., frame)` from Task 6.
- Produces:
  - `SkiaDesktopAcquiredFrame` gains `readonly bufferAge?: 0 | 1`. A missing value counts as 0.
  - `SkiaDesktopAcquiredFrame.present(damage: OutputDamage)`. The damage is in device px. A host that cannot present partially presents in full.
  - Static `frame:` targets have age 1 after their first complete frame and 0 after `replaceFrameTarget`.
  - `SkiaDesktopFrameReceipt` gains `readonly damage: OutputDamage`.
  - When the frame's damage is empty, `present` and the flush are skipped, and `postDraw` still runs with `NO_DAMAGE`.
- Full-damage triggers (the next frame is drawn at age 0):
  - `updateGeometry`
  - `replaceFrameTarget`
  - a palette, colorScheme, reducedMotion or accent change (the preferences subscription, `:840`)
  - a font revision change or a mono/code font swap
- `drawNow()` keeps presenting a complete image. At age 1 the surface is always complete.

- [ ] **Step 1: Write the failing tests:**
  - `first frame is full`
  - `age-1 host gets only this frame's damage`
  - `host without bufferAge is always full`
  - `geometry change is full` (Review Focus 4)
  - `palette change is full`
  - `replaceFrameTarget is full`
  - `empty damage skips present but runs postDraw with no damage`
  - `postDraw receipt carries the presented damage`
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/skia-desktop-environment.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Call `noteSkiaDamage` from Task 1.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(skia): buffer age and output damage in the desktop environment`


**Amendments (2026-11-04):**
- **Implement the kill switch here:** `yore.skia.outputDamage="0"` / `YORE_SKIA_OUTPUT_DAMAGE=0` forces age 0 for every frame. Test: `kill switch forces full frames`.
- **Current lines:** `performFrame` `:749`, `invalidate` `:444`, `currentTrees` `:394-427`, preferences subscription `:906`.
- **Empty damage must not break capture.** Native screenshot and capture call `host.drawNow()` and read pixels in `present()` (`scripts/native/desktop.ts:723-756`, `:836-870`). The browser's paint listeners (`:531`) do the same.
  - `drawNow()` always presents with `FULL_DAMAGE`, or a skipped present still runs the host's capture hook.
  - Test: `screenshotPixels with no damage still returns the frame`.
- `apply` already returns false for no-op batches (`:570-581`). Empty-damage frames now come mostly from animating trees whose sampled values did not change.

### Task 8: Browser: partial present (checkpoint)

**Files:**
- Modify: `sdk/platform/renderer/dom/canvas-presentation.ts`, `sdk/platform/renderer/dom/browser-skia-desktop.ts`
- Test: `sdk/platform/renderer/dom/canvas-presentation.test.ts` (create; a fake 2D context records calls)

**Interfaces:**
- Produces:
  - `createCanvasPresentation(...).present(damage?: OutputDamage): void`.
    - No argument, or `FULL_DAMAGE`: today's full `clearRect` + `drawImage`.
    - Rects: `clearRect(r)` then `drawImage(backing, r, r)` for each rect.
    - A size mismatch between backing and visible canvas: full copy.
  - `createCanvasPresentation(...).bufferAge(): 0 | 1`: 0 until the first present, then 1. A re-created presentation starts at 0, so resize and context restore own their age-0 frame.
  - In `browser-skia-desktop.ts`:
    - `acquireFrame` returns `bufferAge` and forwards `present(damage)`.
    - The second `frame.surface.flush()` (`:478`) is removed; Task 6 flushes once with the damage bounds.

- [ ] **Step 1: Write the failing tests:**
  - `full present copies the whole backing`
  - `rect present clears and copies only those rects`
  - `age is 0 until first present and 0 again for a new presentation` (Review Focus 4)
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/dom/canvas-presentation.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Check in a real browser.**
  - Setup: `?renderer=skia` with `yore.skia.outputDamageVerify="1"`, and the Task 1 app set.
  - Actions: hover over lists and buttons; drag a window; close one; minimize one (genie); switch the theme; resize the viewport; use `--force-device-scale-factor=1.5`; force the software fallback.
  - Expected: no `[skia-output-damage] mismatch` lines.
  - Take a screenshot while hovering in Filer with `yore.skia.outputDamageDebug="1"`: only the two rows should be tinted.
- [ ] **Step 6: Checkpoint.** See this task's Amendments (2026-11-04).
- [ ] **Step 7: Commit.** `feat(skia): browser presents only damaged regions`


**Amendments (2026-11-04):**
- **Current lines:** `present()` `canvas-presentation.ts:143-147`, the second flush `browser-skia-desktop.ts:523`, re-creation on resize `:846-848`.
- **The GPU timer** runs from `acquireFrame` to the flush in `present()` (`:505-529`).
  - When the second flush is removed, end the query right after drawSurface's damage-bounded flush.
  - A skipped present ends it with `end(false)` in `release()` (`:533-536`).
  - Report GPU ms per second and the count of untimed frames, not only per-frame p50.
- **The timer excludes the `present()` 2D copy and Viz,** which is what partial present saves. Measure that with a CDP GPU trace (`disabled-by-default-gpu.service`, `viz`), or report it as unmeasured.
- **Step 6's checkpoint is replaced:**
  - Metrics: p95 CPU total and `--gpu` `gpuMs` p50/p95 plus ms/s.
  - Loads: Mail idle and hover, at dpr 1 and 2. Interleaved runs on the same tree, with the kill switch as the control.
  - Baseline Mail idle: CPU 2.66 / 2.81 ms, GPU 2.74 / 4.00 ms (dpr 1 / dpr 2).
  - Gate: ≥25% on Mail-idle GPU ms/s or hover p95 CPU, or stop and report.

### Task 9: Native Metal and headless hosts

**Files:**
- Modify: `sdk/platform/native/skia/metal.mm`, `sdk/platform/native/skia/abi.h`, `sdk/platform/native/skia/ffi.ts`, `scripts/native/desktop.ts`, `scripts/native/headless-window.ts`
- Test: `sdk/platform/native/skia/ffi.test.ts` (extend; skipped off darwin arm64, with a reason)

**Interfaces:**
- **Metal: a persistent output texture behind a build-time default, chosen by measurement.**
  - The host owns one `MTLTexture` per geometry revision: BGRA8Unorm, `drawableSize`, `RenderTarget | ShaderRead`, with a Skia surface over it.
  - `ys_frame_acquire` returns that surface plus `int32_t* buffer_age`: 1 once the texture holds a frame, 0 after it is created.
  - `ys_frame_present(frame, const int32_t* rects, int32_t count)` works in this order:
    1. flush;
    2. `nextDrawable`;
    3. one blit-encoder copy of the whole texture into the drawable (the drawable's contents are unknown);
    4. present and commit.

    `count = 0` with a non-full frame means no present.
  - Keep the 2-frame backpressure and the stale-geometry checks.
  - The direct path is kept: the drawable is still wrapped each frame, with `buffer_age` 0.
  - `YORE_METAL_OUTPUT_TEXTURE=0|1` selects the path. The default is whichever wins Step 4.
  - Screenshot and capture read the persistent surface when it is active; otherwise they keep today's pre-present snapshot.
- **TS bridge:** `NativeSkiaWindow.acquireFrame` returns `{ ..., bufferAge }`, and `present(damage: OutputDamage)` marshals the device rects.
- **Headless and recording:** `headless-window.ts` reports age 1 after its first frame on the same raster, and 0 when it reallocates or while an `overlay` is installed. The recording cursor overlay paints into the retained raster outside the renderer's region, which is wlroots' software-cursor case.

- [ ] **Step 1: Write the failing tests:**
  - `metal output texture: first frame age 0, then 1, resize 0`
  - `headless with an overlay reports age 0` (Review Focus 4)
- [ ] **Step 2: Run** `bun scripts/native/build-skia-ffi.mjs && bun test sdk/platform/native/skia/ffi.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Measure.**
  - Run the Task 1 native load with `YORE_METAL_OUTPUT_TEXTURE=0` and `=1`, recording compose CPU time, frame interval and `gpuLatencyMs`.
  - The texture path adds a full-screen GPU copy each frame. It wins only if the clipped compose saves more than that copy costs.
  - Set the default to the winner and record the numbers.
- [ ] **Step 5: Verify on the native desktop.** Run `scripts/native/desktop.ts` with the verify flag through the Task 8 actions. Expected: no mismatches, and `screenshotPixels()` equals a full compose.
- [ ] **Step 6: Commit.** `feat(native): Metal output texture with buffer age; headless overlay damage`


**Amendments (2026-11-04):**
- **Current lines:** `ys_frame_acquire` `metal.mm:817`, `ys_frame_present` `:877`, layer flags `:629-630`, ffi `acquireFrame` `:1837-1890`; signatures at `abi.h:391` and `ffi.ts:332`.
- **An unavailable `nextDrawable` at present is a skipped present, not an error.** Otherwise `presentationFailure` disposes the environment (`skia-desktop-environment.ts:854-863`). The texture keeps age 1, and the next present copies it in full.
- **GPU timing:** keep the GPU-time marker at acquire, before Skia records (`:831-839`). Encode the full-texture blit on the present buffer from `host->queue`, so `gpuBusyMs` counts it. Extend the `ys_gpu_time_replay` tests.
- **Memory:** the texture (≈11.8 MB at 2048×1440) sits outside every PictureBudget; say so in the doc.
- **Step 4's measurement is replaced.** Compare (A) direct at age 0 against (B) the persistent texture at age 1 (clipped compose plus one full blit).
  - Runs: interleaved, same FFI, `YORE_SKIA_GPU_TIME=1`, using the kill switch or `YORE_METAL_OUTPUT_TEXTURE`.
  - Metrics: `gpuBusyMs` p50/p95 and busy ms/s, compose CPU p50/p95, interval, presented-frame count, plus `gpuIdleGapMs` as secondary.
  - Loads: Mail idle, no-Mail clock idle, hover, device-pixel drag, and a full-damage case (genie or cube). Also measure B's floor on a tiny-damage frame.
  - Decision: B becomes the default only if its idle saving exceeds its drag/full-damage regression in busy ms/s, beyond the run-to-run spread (busy 3.4–4.3 ms).

### Task 10: Bounded effect damage

**Files:**
- Modify: `sdk/platform/renderer/skia-window-effects.ts`
- Test: `skia-window-effects.test.ts`

**Rules.** While a run is going, `FULL_DAMAGE` is replaced by bounds the CPU knows:
- **Genie and sheet:** the window capture rect ∪ the target rect ∪ the mesh bounds of this frame and the last.
- **Flip:** the quad's bounds, this frame and the last.
- **Wobble:** the mesh vertex bounds + the gutter, this frame and the last.
- **morphResize:** the old ∪ new `effectGeometry` rect.
- **Dissolve and reveal:** the capture rect plus a particle margin taken from `skia-dissolve.ts`'s particle-travel constants. If the shader gives no bound, leave these full.
- **The cube stays full.**

- [ ] **Step 1: Write the failing tests:**
  - `genie frame damage covers this and the previous mesh`
  - `wobble damage covers displaced vertices`
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the Task 6 oracle** on a genie minimize and restore, a close, and a wobble drag. Expected: no mismatches.
- [ ] **Step 4: Commit.** `perf(skia): bound window-effect damage`

### Task 11: Bounded damage for non-window roots

**Files:**
- Modify: `sdk/platform/renderer/skia-renderer.ts` (`#paintDisplayList` / `prepare`)
- Test: `skia-output-damage-roots.test.ts`

**Rule.** When a display-list root re-records and `#sceneDamage(previousScene, maxArea)` returns bounded rects, report those rects, translated, instead of old ∪ new bounds. A null answer keeps old ∪ new bounds. This makes the taskbar clock tick damage only the clock.

- [ ] **Step 1: Write the failing test:** `taskbar-like root changing one text node reports only that node's extent`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** it and the Task 6 tests. Expected: PASS.
- [ ] **Step 4: Commit.** `perf(skia): bounded damage for non-window roots`

### Task 12: Opaque regions

**Files:**
- Modify: `sdk/platform/renderer/output-damage.ts`, `sdk/platform/renderer/skia-renderer.ts`
- Test: `output-damage.test.ts`, `skia-output-damage-compose.test.ts`

**Interfaces:**
- `RootPresentation` gains `opaque: Rect | null`. A window root's opaque region is its root rect (not the gutter), and only when all of these hold:
  - composite opacity is 1;
  - the root background is an opaque solid;
  - no effect is running on it;
  - every descendant canvas is declared `opaque`.

  This is the same conservative test as `hostOpaque` in `sdk/platform/renderer/dom/compositor.ts`.
- `subtractOpaque(region: OutputDamage, opaque: readonly Rect[]): OutputDamage` (pure). It returns the region minus the opaque rects, as at most `OUTPUT_DAMAGE_MAX_RECTS` rects.
- **Compose:** each root is drawn under a clip of `R` minus the opaque regions of the roots above it. A root whose clip is empty is skipped. This is wlroots' per-node visible region.
- **Occluded roots** are not presented, so their worker frame callbacks are withheld (occlusion parks them). Change `#deliverWorkerFrames` (`:5182-5188`) to re-invalidate only roots hidden behind an effect snapshot, never occluded ones, so an occluded worker window does not re-invalidate every frame.

- [ ] **Step 1: Write the failing tests:**
  - `subtractOpaque splits a rect around a covering rect`
  - `root fully under an opaque active window is skipped and gets no worker callbacks`
  - `a 0.92 inactive window is never opaque`
  - `partially covered root paints only its visible part; pixels equal full compose`
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** the tests. Expected: PASS.
- [ ] **Step 4: Commit.** `perf(skia): opaque regions`

### Task 13: Final measurement, docs, wrap-up

**Files:**
- Modify: `docs/perf/2026-11-skia-output-damage.md`, and `.claude/rules/workers.md` (one paragraph in the compositor section, pointing at the flags)
- Create: `docs/skia-output-damage.md`, covering the model, each host's buffer-age answer, the full-damage triggers and the flags. Also a blog post under `blog/`, written with the `session-blog-post` skill.

- [ ] **Step 1: Re-run the Task 1 scorecard** on the browser (GPU and SwiftShader, labelled) and native Metal. Record p50/p95 per-frame CPU total, frame interval, native `gpuLatencyMs`, and mean damage fraction for each load.
- [ ] **Step 2: Write the docs.** The rule to state: a new root kind, effect or host overlay must report its bounds or damage full, and the verify flag is how a change proves it.
- [ ] **Step 3: Run** `bun run lint && bun run format:check && bun run typecheck` and every test named in Tasks 1–12. Expected: all pass.
- [ ] **Step 4: Commit and open the PR** with before/after screenshots, including one with the damage tint on (`gh pr create --attach`).


**Amendments (2026-11-04):**
- **Step 1's metrics are replaced:**
  - native: compose CPU, `gpuBusyMs` and busy ms/s;
  - browser: CPU total, `gpuMs` and GPU ms/s (stating that this excludes the present copy and Viz);
  - mean damage fraction, from the `noteSkiaDamage` rects.
- **Loads:** the same as Task 9's, with the device and environment recorded with every number.

## Out of scope

- **Worker-canvas windows, and the rich-text and terminal caret blink,** still call `tree.invalidate()`, so each one damages its whole window every frame. Narrowing them to `invalidateNode` is per-window work, independent of this plan.
- **`canvas-ui-environment.ts` and canvas widgets** stay on full presents. Each has a single root, so there is nothing to diff.
- **The helper child's `NativeDesktopFramePublisher`** keeps its full copy. It can adopt `receipt.damage` (Task 7) later.
- **Animated full-screen wallpapers (`desktopVisual`)** damage the whole screen on every frame they animate. That is true damage.
- **Roll-up (shade) frames** damage the window's old ∪ new bounds; narrowing to the moving cut band needs a "cut" notion in `RootPresentation` — deferred (Ruling R7).
