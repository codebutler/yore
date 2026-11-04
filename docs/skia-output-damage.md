# Skia output damage

Each Skia desktop frame recomposites and presents only the screen area that
changed, the way a Wayland compositor does (wlroots' `wlr_scene` and damage
tracking). It runs on every host: browser WebGL, browser software, native
Metal, native headless/recording and static `frame:` targets.

The measured effect, the method and every number are in
`docs/perf/2026-11-skia-output-damage.md`. The plan and its rulings are in
`docs/superpowers/plans/2026-11-03-skia-output-damage.md`. This page is how it
works, what forces a full frame, and what a change to the renderer has to do.

## The model

One rule decides everything: **never present pixels that differ from a full
recomposite of the same state.** When a change's bounds are unknown, damage the
whole output. A missed damage is a visual bug; an over-damage only costs time.

Each frame has two phases (`drawSurface`, `skia-renderer.ts`):

1. **Prepare.** Every root brings its own cache up to date off screen
   (`SkiaTree.prepare()`: the existing reuse/repaint/record decision tree and
   the window's `#pictureBacking`) and reports its *content damage* in desktop
   coordinates. The compositor builds each root's *presentation record*
   (`RootPresentation`: bounds, opacity, stacking key, visibility, content
   damage, opaque region) and diffs it with the last frame's (`diffRoots`).
   Together these are the frame's *output damage*.
2. **Compose.** The compositor clears and blits only inside that region,
   back to front, under a clip (`SkiaTree.blit()` draws a root's picture and
   nothing else). The host presents only that region where it can.

Roots that change nothing report nothing: a hover that moves between two rows
of a list damages those two rows; a clock tick damages the clock text.

Pure parts live in `sdk/platform/renderer/output-damage.ts` (headless,
bun-tested): `diffRoots`, `unionDamage`, `toDevice`, `regionFor`,
`occludeContent`, `subtractOpaque`, and the constants
`OUTPUT_DAMAGE_MAX_RECTS = 8` (past it the cheapest pair merges),
`OUTPUT_DAMAGE_FULL_FRACTION = 0.5` (a union covering more than half the
output becomes full), `OUTPUT_DAMAGE_AA_OUTSET = 1` (device px added after
rounding outward) and `WINDOW_PICTURE_GUTTER = 16` (a window's bounds include
its shadow gutter). Device rects clamp to the surface's real size, not to
geometry times scale.

### Bounds a root must report

| Root | Damage when it changes | Bounds fall back to |
| --- | --- | --- |
| Window (cached raster) | the nodes the scene diff names, plus hover, focus and scroll targets, at old and new extents | the window rect plus gutter |
| Window rolling up or down (shade) | the window's old and new bounds each frame (ruling R7) | the same |
| Display list (taskbar, desktop icons, popovers, vignette) | the nodes the scene log names or whose laid-out node differs, at old and new extents; plus the painter's direct reads (hover, focus) and animating regions | old and new bounds, when nothing names the change (first record, root moved, theme/font/scale change, more than 128 nodes) |
| Window effects (genie, sheet, flip, wobble, morph, fade/wipe/interlace) | each mesh's box and capture rect, this frame's and the last frame's | full for a run's first and last frame, burn, dust, a pending close capture and the cube |
| Opaque windows | `RootPresentation.opaque`: a change wholly under an opaque root damages nothing; a root wholly covered is not drawn or presented | not opaque when in doubt |

## Buffer age, per host

There is no damage ring (wlroots keeps one because a client's swapchain hands
back buffers of age 2-3). Every host's output is one surface the compositor
owns and that keeps its contents, so a frame is told **age 1** (the surface
still holds the last frame presented on it) or **age 0** (it does not; compose
everything). Per-drawable ages on Metal were rejected: CAMetalLayer promises
nothing about what a reused drawable holds, and guessing breaks the rule above.

| Host | Surface | Age 1 when | Age 0 after |
| --- | --- | --- | --- |
| Browser, GPU | the WebGL backing canvas (never in the document, never cleared by compositing); `createCanvasPresentation` | a frame was presented on this presentation | first frame, resize, DPR change, WebGL context restore, 2D context loss/restore of the visible canvas |
| Browser, software | the CPU surface behind the same presentation | same | same |
| Native Metal | one persistent BGRA8 output texture per geometry revision (`metal.mm`, `outputMode`) that present copies into the drawable | the texture holds a complete presented frame | new texture (first frame, resize, new revision), a present under way |
| Native Metal, direct (`YORE_METAL_OUTPUT_TEXTURE=0`) | the drawable | never | always |
| Headless / recording (`headless-window.ts`) | the retained raster | after the first frame on the same raster | raster reallocated, a host overlay installed (the recording cursor paints outside the damage, like wlroots' software cursor), the first frame after it is removed |
| Static `frame:` targets | the target's surface | the target has completed a frame | `replaceFrameTarget`, an incomplete frame |

The environment adds its own reasons on top of the host's answer
(`skia-desktop-environment.ts`): a geometry generation or font revision
change, the desktop cube running or just ended (it drew over the roots),
a previous frame that drew but was not presented (`touched`), and the kill
switch. A host that returns no frame (minimised, no drawable) keeps its age;
the host owns the age after a loss and must report 0 for a surface it cannot
prove it kept.

The visible browser canvas is only written with `clearRect(r)` followed by
`drawImage(backing, r, r)`, so the result is right whatever the backing's alpha
is. Native present copies the whole texture into a fresh drawable (the copy is
cheap next to the draw; `count -1` is full, `0` is none).

## What forces a full frame

Age 0 (above), and, at age 1, any of:

- a root's first presentation, or an unknown (`null`) or non-finite extent;
- a union of damage covering more than `OUTPUT_DAMAGE_FULL_FRACTION` of the
  output;
- a window effect's first and last frame, burn and dust dissolves, a pending
  close capture, and the cube;
- a second compose pass while effects run (never cut by a clip), a late
  prepare whose change may lie outside the first pass, a nested
  `drawSurface`, a root retired during compose, and an effect that drew
  outside its plan (`takeOverflow()`: the frame is composed whole, logged
  under the debug flags);
- the verify oracle finding a mismatch (the frame is corrected and presented
  full);
- `drawNow()` for a screenshot or capture: it always returns and presents the
  full frame, even when the damage was empty.

`yoreOutputDamage.frames()` records `fullBecause` for a frame that went full
at age 1.

## Kill switches

Every A/B uses these, so no scratch branch is needed. Browser keys are
`localStorage` and take effect on the next frame; set them before reload for
the boot frames.

| Switch | Effect |
| --- | --- |
| `localStorage["yore.skia.outputDamage"]="0"` / `YORE_SKIA_OUTPUT_DAMAGE=0` (native, bound by `scripts/native/desktop.ts`) | age 0 and full frames everywhere |
| `localStorage["yore.skia.opaqueRegions"]="0"` / `YORE_SKIA_OPAQUE_REGIONS=0` | roots are composed in full under the clip; no occlusion |
| `YORE_METAL_OUTPUT_TEXTURE=0` | native draws straight into the drawable (age 0) |

## Debug flags

All flags stay in the tree. Log prefix `[skia-output-damage]`; set the
`localStorage` keys and reload.

| Flag | What it does |
| --- | --- |
| `yore.skia.outputDamageDebug="1"` | tints each frame's damaged regions on the presented surface; `yoreOutputDamage.dump()` / `.frames()` list recent frames (age, damage, `fullBecause`, `verified`, `occlusion`) |
| `yore.skia.outputDamageVerify="1"` | the pixel oracle: every clipped frame is compared with a full compose of the same state, through the same compose path, on the real surface. A mismatch warns, presents full and counts in `yoreOutputDamage` |
| `yore.skia.outputDamageVerifyDetail="1"` | with verify, on a mismatch composes the roots one by one in full and under the clip and logs the first differing root |
| `yore.skia.paintTraceDebug="1"` | the paint-outcome trace: `yoreSkiaPaint.dump()` / `.frames()` per root (`reused`, `repainted`, `recorded`, `held`, `direct:<reason>`, `blit:skipped occluded`) and every cause that asked for a frame |
| `yore.skia.gpuTimerDebug="1"` | browser GPU timer: GL time of the page's CanvasKit context per frame, `yoreSkiaPerformance.gpu()`. It excludes the present copy and the browser's own compositing (Viz) |
| `YORE_SKIA_GPU_TIME=1` | native: Skia's and the present command buffers' GPU spans, `gpuBusyMs` per frame in `poll()` (`YORE_SKIA_GPU_TIME_TRACE=1` adds log lines) |
| `yore.skia.damageVerify="1"` | the older window/display-list reuse check (cached paint compared with a direct paint) |
| `yore.skia.performance="1"` | the frame profiler (`yoreSkiaPerformance`), including each frame's damage note (rects, fraction, age) |
| `yore.skia.opaqueRegions` | see Kill switches; with the debug or verify flag on, frames carry `occlusion` |

`scripts/perf/skia-output-damage-baseline.mjs` (browser, over CDP) and
`scripts/perf/skia-output-damage-native-baseline.ts` (a real native window)
drive all of these: `--damage-verify`, `--paint-trace`, `--gpu`,
`--present-verify` / `--pixel-check`, `--loads`, `--local key=value[,key=value]`.
The Reproduce blocks in the perf document give the exact commands.

## The rule for new roots, effects and overlays

**A new root kind, a new window effect or a new host overlay must report its
bounds or damage full.** There is no third answer: a root that draws pixels
the compositor was not told about leaves stale pixels on a partial frame.

- *A root kind* reports `RootPresentation.bounds` including everything it
  paints (shadow, glow and gutter overhang), and `content` damage that covers
  everything that changed, or `FULL_DAMAGE`. A root with no known extent
  reports `bounds: null`, which is full. It reports an `opaque` region only
  when every pixel is provably opaque; when in doubt, `null`.
- *A window effect* adds its draws to `outputDamage()` in `advance()`, using
  the same geometry `paint()` draws with, this frame's and the last frame's.
  If a draw has no provable bound (a particle shader), the effect is full.
  `paint()` checks its draws against the plan and flags an overflow.
- *A host overlay* (a cursor, a recording watermark, anything painted into
  the surface outside the renderer) makes the host report age 0 while it is
  installed and on the frame after it is removed, or the host paints it into
  the presented copy only.

**The verify flag is how a change proves it.** Run the baseline with
`--damage-verify` over a load that exercises the change at dpr 1, 1.5 and 2
(and native when the host is involved), and read the mismatch count: it must
be 0 with a non-vacuous number of clipped frames. Add a compose test that
compares the clipped frame with a fresh full compose of the same state
(`skia-output-damage-compose.test.ts` is the pattern: CPU CanvasKit, the
`gf-22` face). Cover a 37 px move then a close (no shadow trail), scale 1.5,
and a translucent inactive window over content that changes beneath it.

## Follow-ups

Deferred minors and known gaps, none of which affects correctness:

- **Cost, not correctness.**
  - Window roll-up (shade) damages the window's old and new bounds each frame; narrowing to the moving cut band needs a "cut" notion in `RootPresentation` (ruling R7).
  - Morph frames are mostly full (a direct paint has no known extent).
  - Start-menu and context-menu slide-ins are full (direct paint, unbounded).
  - Clock app face frames are mostly full (uninvestigated).
  - A direct window with no current extent has unknown bounds, so a window whose text changes every second goes full after three misses.
  - A full frame with a drain while effects run composes twice.
  - An occluded-but-not-hidden native window retries without backoff.
- **Out of scope for this plan.**
  - Worker-canvas windows, and the rich-text and terminal caret blink, still call `tree.invalidate()`, so each damages its whole window every frame. Narrowing them to `invalidateNode` is per-window work.
  - `canvas-ui-environment.ts` and canvas widgets stay on full presents (one root each, nothing to diff).
  - The helper child's `NativeDesktopFramePublisher` keeps its full copy; it can adopt `receipt.damage`.
  - Animated full-screen wallpapers (`desktopVisual`) damage the whole screen every frame they animate. That is true damage.
- **Robustness.**
  - Native device loss is unhandled: report age 0 or throw when the context is abandoned.
  - `releasePicture` resets the stamp composition, defeating superseding detection mid-composition; a nested `drawSurface` would make the outer late damage look like a first prepare.
  - Drained trees are prepared without a visibility check, and an every-frame-drained direct window records once per frame.
  - `SkiaWindowEffects.dispose()` clears `#wobbles` without `#endWobble`.
  - The cached background `Paint` is never deleted, and a debug install that threw is never retried.
  - Radial gradients have no hard-stop bias (the linear fix for the dpr 1.5 pixel-centre tie is in; a radial tie is possible).
  - With verify on, the oracle's full compose marks every root presented, so worker callbacks differ under verify.
  - Software fallback freezes after a genie minimize ("effect meshes require a GPU surface" thrown every frame): pre-existing on `origin/main`, needs its own issue.
- **Tests and tooling.**
  - No test of a real `receipt.current()` going false after a draw; `updateMonoFonts` bump untested in isolation; the profiler logs `drawNow` as fraction 1.
  - A table test over all window-effect run kinds is missing; the running-effects test allows three extra frames where one occurs.
  - Test comments to fix: `(40,30)` should read `(10,30)`, a hover-in-record comment overclaims, the focus test lacks `rects > 0`, the effect negative lacks a `BLIT_OCCLUDED` check, `frames.at(-1/-2)` is fragile, and the native copy-timing test has an absolute 0.005 ms floor.
  - The baseline scripts click Wrench's "Open" at a hard-coded offset and use fixed sleeps instead of readiness waits; the browser script's `arg()` keeps only the first `--local` (pass `a=1,b=2`).
