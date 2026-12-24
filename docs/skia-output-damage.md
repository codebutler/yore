# Skia output damage

Each Skia desktop frame recomposites and presents only the screen area that
changed, the way a Wayland compositor does (wlroots' `wlr_scene` and damage
tracking). It runs on every host: browser WebGL, browser software, native
Metal, native headless/recording and static `frame:` targets.

Background and measurements are in `blog/2026-11-03-the-plan-we-paused.md`. This page is how it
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
| Native Metal | one persistent BGRA8 output texture per geometry revision (`yore-native/src/skia/metal.rs`, `output_mode`) that present copies into the drawable | the texture holds a complete presented frame | new texture (first frame, resize, new revision), a present under way |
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
| `localStorage["yore.skia.outputDamage"]="0"` / `YORE_SKIA_OUTPUT_DAMAGE=0` (native, bound by `scripts/native/desktop.ts`) | age 0 and full frames everywhere, and canvas pictures drawn whole |
| `localStorage["yore.skia.opaqueRegions"]="0"` / `YORE_SKIA_OPAQUE_REGIONS=0` | roots are composed in full under the clip; no occlusion |
| `YORE_METAL_OUTPUT_TEXTURE=0` | native draws straight into the drawable (age 0) |

## Debug flags

All flags stay in the tree. Log prefix `[skia-output-damage]`; set the
`localStorage` keys and reload.

| Flag | What it does |
| --- | --- |
| `yore.skia.outputDamageDebug="1"` | tints each frame's damaged regions on the presented surface; `yoreOutputDamage.dump()` / `.frames()` list recent frames (age, damage, `fullBecause`, `verified`, `occlusion`) |
| `yore.skia.outputDamageVerify="1"` | the pixel oracle: every clipped frame is compared with a full compose of the same state, through the same compose path, on the real surface. A mismatch warns, presents full and counts in `yoreOutputDamage`. A canvas picture drawn over in a part is compared with it drawn whole, and counts there too: the compose cannot see that fault. An edge pixel has room there (`pictureDelta`): CanvasKit covers the edge of a curve otherwise within a clip |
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

## Completion and remaining bounds

The output-damage implementation and its six follow-up batches are merged:
#2252, #2255, #2264, #2277 (also carrying #2274), #2281, #2282 and #2297.
Issue #2250, the software-surface minimize freeze, is closed. The former
follow-up list below this document's original version is historical: those
robustness and test fixes shipped in the follow-up batches.

- Software surfaces finish GPU-only effects in their final state.
- Native acquisition failures release their resources, covered windows back
  off retries, and device loss refuses new frames safely. Device loss still
  requires a relaunch; automatic device recreation is not implemented.
- Renderer cleanup, gradient hard-stop alignment, verifier callback isolation,
  drag settlement, waiting-effect timeouts and atlas generation tracking are
  covered by regression tests.
- Perf scripts wait for readiness with bounded timeouts. Repeatable `--local`
  settings work; opening Wrench no longer clicks a fixed screen coordinate.
- Window shade now remembers the device-aligned bottom band from the previous
  frame and redraws its union with the new band, including the bottom shadow.
  The cut is shared with painting and its clock is pinned for the composition.
  Entry, exit, content changes and unknown bounds retain whole-root damage.
  Pixel tests cover roll-up, restore, reversal and concurrent changes at
  scales 1, 1.5 and 2.
- The atlas suite also forces a snapshot during a **partial window repaint**:
  it requires a whole-window repair in that frame and exact full-paint pixels.

### Taskbar hover cost

The earlier +0.4 ms hover-sweep p95 observation was investigated in batch 6.
The proposed fix for recording once at motion end did not explain it: two
before runs were 2.59/2.50 ms and two after runs 2.49/2.59 ms. Tracing found
73 legitimate taskbar list records in eight seconds (40 layout changes and
31 layout-plus-hover changes) while paint-only fades ran. There were no
`direct:motion` frames in that sweep. The cost is rebuilding a changed list,
not an unaccounted redraw or a remaining correctness bug. No frame-rate cap
or animation change was made. Further reducing it would require caching
within a display-list root; it is a separate optimization, not a missing fix.

### Conservative fallbacks

A root whose extent cannot be proven still requests full damage. This covers
some morph/direct-paint frames, menu slide-ins and mirrored windows. A root painted
live because it shows a canvas reports the canvas alone when nothing else in it
changed (`#liveChange`), and of the canvas the part that changed when that is known:
a command stream's two pictures are compared (`drawing/picture-change.ts`), and a
worker's lease may say (`SkiaWorkerSurfaceLease.changed`; the Linux compositor's
does, from its client's damage). A video, a mirror, a running animation or motion,
and a backdrop blur anywhere in the root make it whole. Other worker canvases
report their whole box, and terminal carets may invalidate their whole window.

Single-root canvas environments and the helper child's frame publisher retain
full presents/copies. Every retained-output host reports whether its previous
frame is valid; an unknown buffer always receives a full redraw.
