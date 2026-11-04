# Skia Frame Cost Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the two costs the output-damage ceiling spike found to dominate a Skia desktop frame:
- window rasters thrashing the picture budget on native, where every window re-records every frame;
- full-screen display-list roots painting `direct` every frame.

Then re-measure whether output damage is still worth building.

**Architecture:** Three changes, in order:
1. The window-picture budget never evicts a picture the current frame uses. Its soft limit applies only to pictures from older frames, and a hard ceiling bounds the worst case.
2. A flag-gated paint-outcome trace names why each root paints `direct` and who keeps invalidating. It records evidence first; fixes come in step 3.
3. Each cause found is fixed generically, so those roots cache like windows do.

**Tech Stack:** TypeScript, CanvasKit (CPU build in `bun test`), the native Metal host, agent-browser.

**Spec:** No separate spec. This plan argues from the measurements in `docs/perf/2026-11-skia-output-damage.md` (Task 1 baseline and Task 2 ceiling spike of `docs/superpowers/plans/2026-11-03-skia-output-damage.md`).

## Background (measured 2026-11-03)

- **`PictureBudget`** (`sdk/platform/renderer/skia-picture-budget.ts`) is one LRU shared by all hosts, with `limit = 64 MiB`. `reserve()` evicts the oldest entries until the new one fits.
  - The global instance is `windowPictures`; `skia-masks.ts:81` has a separate `iconAtlasPictures` (8 MiB).
  - With 10 windows at scale 2 the working set exceeds 64 MiB, so every window re-records every frame (`yore.skia.damageDebug` shows `cached: false`, `misses` climbing).
  - On native, raising the limit to 1 GiB took p50 frame interval from 21.6 to 8.5 ms and compose from 14.0 to 3.1 ms.
- **The remaining native compose (about 3.1 ms)** is four display-list roots painting `direct` every frame: the desktop (blueprint), the vignette, the taskbar, and the desktop icon surface. Three of them cover the screen.
  - In the browser, with Mail open, the taskbar paints `direct` at about 2 ms a frame. With Mail open the desktop also never goes idle: it draws 349 frames in 5 s at rest.
  - Display-list roots paint `direct` when caching is off, there are mirrors, `painter.animating`, `motionActive` or `#samplesSurfaces` (`skia-renderer.ts` `#paintDisplayList`, about `:2425-2480`).
  - Tray icons are backed Canvases (`shell/taskbar/tray-instance.ts:93`), which is a candidate for `#samplesSurfaces`. This is unverified.

## Global Constraints

- **Instrument before theorizing** (CLAUDE.md, `.claude/rules/freeze-diagnosis.md`):
  - Every claim about a cause names the measurement that shows it.
  - Every number records renderer, dpr and core count.
  - Debug flags stay in the tree: `localStorage["yore.skia.<thing>Debug"]="1"`, a `[skia-<thing>]` log prefix, and a `dump()` global.
- **Nothing below the app may detect a specific app.** No branching on Mail, the taskbar, or any app id or title. A per-frame redraw caused by an app's content is fixed in the generic layer that handles that kind of content. If the content truly animates, only that content repaints.
- **Never present pixels that differ from what was there before.** Every cached path must stay pixel-identical to direct painting. Run `yore.skia.damageVerify` while verifying.
- **Renderer-boundary rules** (`.claude/rules/platform-layering.md`).
- **Tests:**
  - Use the CPU CanvasKit build with the `fonts/gf-22.woff2` face, as `skia-hover-invalidate.test.ts` does.
  - Run only the targeted `bun test` files named in each task, plus `bun run lint && bun run format:check && bun run typecheck`.
- **Measurement** uses the Task 1 scripts (`scripts/perf/skia-output-damage-baseline.mjs`, `scripts/perf/skia-output-damage-native-baseline.ts`) with the same app set and loads. Record results in `docs/perf/2026-11-skia-output-damage.md`.

## Review Focus

1. **Many large visible windows on a HiDPI screen.** Memory stays bounded by the hard ceiling, and the windows past the ceiling paint direct without failing. Test in Task 1.
2. **A window that stops being presented** (minimized, or on another virtual desktop). Its raster becomes evictable under the soft limit. Test in Task 1.
3. **A root that caches its static part while a sampled surface (tray canvas, video) changes.** The sampled surface still shows its latest frame each time it commits. Test in Task 3.
4. **Theme switch, scale change, or font load while roots are cached.** Every cached root repaints. Test in Task 3.
5. **An app whose content really animates** (a spinner, a worker canvas). Only that content repaints each frame, and the rest of its root comes from cache. Test in Task 3.

---

### Task 1: The picture budget never evicts the current frame's pictures

**Files:**
- Modify: `sdk/platform/renderer/skia-picture-budget.ts`; `sdk/platform/renderer/skia-renderer.ts` (call `beginFrame` once per `drawSurface`)
- Test: `sdk/platform/renderer/skia-picture-budget.test.ts` (create, or extend if it exists)

**Interfaces:**
- `class PictureBudget`:
  - `constructor(limit = 64 * 1024 * 1024, ceiling = 512 * 1024 * 1024)`
  - `beginFrame(): void` starts a new frame generation.
  - `reserve(owner, bytes): boolean` and `touch(owner): void` mark the owner as used in the current generation.
  - `reserve` evicts, oldest first, only entries **not** used in the current generation, until `bytes` fits under `limit`.
  - If the entries still left over `limit` all belong to the current generation, `reserve` succeeds as long as the total stays ≤ `ceiling`. Otherwise it evicts nothing more and returns `false`, so the caller paints direct, as it does today when a reservation fails.
  - `bytes` and `size` keep their meaning. `forget` is unchanged.
- `windowPictures` is constructed with those defaults. `iconAtlasPictures` keeps its 8 MiB limit, with the ceiling equal to its limit, so its behaviour is unchanged.
- `drawSurface` calls `windowPictures.beginFrame()` once per frame, before any root paints.

- [ ] **Step 1: Write the failing tests:**
  - `entries used this frame are not evicted to make room`
  - `older-frame entries are evicted oldest first under the limit` (Review Focus 2)
  - `current-frame growth past the limit succeeds up to the ceiling`
  - `a reservation past the ceiling fails without evicting current-frame entries` (Review Focus 1)
  - `a limit-equals-ceiling budget behaves exactly like before`
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/skia-picture-budget.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it plus `skia-damage-repaint.test.ts`, `skia-composition.test.ts` and `skia-hover-invalidate.test.ts`. Expected: PASS.
- [ ] **Step 5: Measure on native Metal.** Run the full set with `scripts/perf/skia-output-damage-native-baseline.ts` (shipped defaults, no limit override). Expected:
  - p50 interval and compose land near the 1 GiB experiment (8.5 / 3.1 ms);
  - `yore.skia.damageDebug` (or the equivalent native log) shows windows cached, not re-recording every frame.

  Record the result.
- [ ] **Step 6: Commit.** `perf(skia): never evict the current frame's window pictures`

### Task 2: Paint-outcome trace and diagnosis

**Files:**
- Create: `sdk/platform/renderer/skia-paint-trace.ts`. It owns the `yore.skia.paintTraceDebug` flag, a bounded ring of the last 240 frames, and `globalThis.yoreSkiaPaint = { dump(), frames(), reset() }`.
- Modify: `sdk/platform/renderer/skia-renderer.ts` (record at the sites that choose a paint outcome), `sdk/platform/renderer/skia-desktop-environment.ts` (record why the frame was scheduled)
- Test: `sdk/platform/renderer/skia-paint-trace.test.ts`
- Modify: `docs/perf/2026-11-skia-output-damage.md` (diagnosis section)

**Interfaces:**
- `type PaintOutcome = "reused" | "repainted" | "recorded" | "held" | { readonly direct: "caching-off" | "mirrors" | "painter-animating" | "motion" | "samples-surfaces" | "misses" | "budget" }`
- `notePaint(rootId: number, kind: "window" | "displayList", outcome: PaintOutcome, detail?: string): void`. For `painter-animating` and `samples-surfaces`, `detail` names the node ids and kinds responsible.
- `noteFrameCause(cause: string): void`. Called wherever the desktop's `invalidate()` or `schedule()` is reached, `cause` is the immediate caller (for example `apply`, `command:<type>`, `tree.invalidate`, `animate:<which>`) and, while the flag is on, the top two app-side stack frames.
- Every function is a no-op without the flag. With the flag off, nothing reads a clock or builds a string.

- [ ] **Step 1: Write the failing tests:**
  - `notePaint records per-frame outcomes in a bounded ring`
  - `flag off records nothing and allocates nothing`
  - `a direct outcome carries its reason and responsible nodes`
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/skia-paint-trace.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it and wire it into the renderer and the environment.**
- [ ] **Step 4: Run** it plus `skia-desktop-environment.test.ts` and `skia-composition.test.ts`. Expected: PASS.
- [ ] **Step 5: Diagnose, without fixing.** Run the browser full set (Mail open) and the native full set with the flag on. For each of the four `direct` roots, write down the reason and the responsible nodes. For Mail's per-frame redraw, write down the `noteFrameCause` chain: which node or widget, and which mechanism. Put the findings and evidence into a "Frame-cost diagnosis (frame-cost Task 2)" section of the perf doc, naming each cause's generic mechanism, not the app.
- [ ] **Step 6: Commit.** `perf(skia): paint-outcome trace and frame-cost diagnosis`

### Task 3: Fix each diagnosed cause generically

**Files:** decided by Task 2's diagnosis. Expected sites:
- `sdk/platform/renderer/skia-renderer.ts` (`#paintDisplayList`, `#samplesSurfaces`)
- the widget or animation source Task 2 names (under `sdk/gui/` or `sdk/platform/`, never `apps/` or `shell/` detection)
- tests beside each change

**Rules (binding regardless of the cause found):**
- **A display-list root that samples a surface** (canvas or video) caches everything except the sampled surfaces, and draws those live at their recorded position. A surface commit damages only its own node. Do not cache the sampled pixels inside the root picture.
- **A root marked `painter-animating` or `motion` only because one descendant animates** keeps its picture for every other node, and repaints only the animating node's extent each frame. If the renderer cannot bound that extent, the root stays direct; record why in the perf doc.
- **An invalidation that changes nothing visible** (an `apply` or `command` with no paint-relevant effect, re-sent every frame) must stop requesting frames at its source: either the generic mechanism stops re-sending, or the environment ignores patches that change nothing. Fix it in the layer that owns the mechanism.
- Every cached path is checked with `yore.skia.damageVerify` and stays pixel-identical.

- [ ] **Step 1: Write a failing test for each cause.** Use real widgets on CPU surfaces. For each cause, the test asserts the root's outcome is now `reused` or `repainted` instead of `direct`, and that its pixels equal direct painting. Add the Review Focus tests:
  - `sampled tray canvas commit repaints only that canvas and shows its new frame` (Review Focus 3)
  - `theme/scale/font change repaints cached display-list roots` (Review Focus 4)
  - `one animating spinner repaints only its extent; the rest of the root is reused` (Review Focus 5)
  - `an unchanged re-applied patch schedules no frame`
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement**, one cause at a time, committing after each passes. Message: `perf(skia): <root/mechanism> caches instead of painting direct`.
- [ ] **Step 4: Run every touched test file**, plus `skia-damage-repaint.test.ts`, `skia-composition.test.ts`, `skia-desktop-environment.test.ts` and `skia-hover-invalidate.test.ts`. Expected: PASS.
- [ ] **Step 5: Verify in a real browser and natively, with `yore.skia.damageVerify` on.** Run the full set; open the tray and Start menu; switch theme; hover; play a video if one is available. Expected: no damage-verify mismatches, and with Mail open the desktop idles (only the clock's frames while the pointer is parked).

### Task 4: Re-measure, decide on output damage, and ship

**Files:**
- Modify: `docs/perf/2026-11-skia-output-damage.md`, `docs/superpowers/plans/2026-11-03-skia-output-damage.md` (a status note at the top)
- Create: a blog post under `blog/` (`session-blog-post` skill)

- [ ] **Step 1: Re-run the Task 1 baseline** (browser GPU full set and no-Mail, native full set and Filer-only).
- [ ] **Step 2: Re-run the ceiling spike.** Re-apply `/tmp/claude/ceiling-spike.diff` on a scratch branch, measure, then delete the branch.
- [ ] **Step 3: Apply the output-damage go/no-go rule** (its Task 2: at least 25% on browser hover p95 CPU, or on native full-set p50 interval or compose). Write the before/after table and the decision into both docs. If it is go, the output-damage plan resumes at its Task 3.
- [ ] **Step 4: Gates and PR.**
  - Run `bun run lint && bun run format:check && bun run typecheck` and every test named above.
  - Write the blog post.
  - Open the PR. The body carries the before/after numbers. No screenshots are needed, since nothing changes visually; state that the damage-verify flag found no mismatches.
