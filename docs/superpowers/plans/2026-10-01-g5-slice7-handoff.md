# G5 handoff: slices 7–8 and 14 (written 2026-10-01)

For whoever picks up G5 after slice 6. Read the G5 section of
`docs/superpowers/plans/2026-09-23-wrench-coverage-track.md` first (each done
slice has a "Done (slice N)" note there), then the Stage 3 handoff
(`docs/superpowers/plans/2026-10-01-g5-stage12-handoff.md`, on branch
`g5-stage12-handoff`), whose parity recipe and gotchas still hold.

## Where the stack is

| Slice | PR | Branch | State |
|---|---|---|---|
| 1 desktop layer + made games | #1367 | g5-1-mount | merged |
| 2 made wallpapers/savers, `Screen.cell/obstacles` | #1369 | g5-2-wallpaper | merged |
| 3 made game owns the keyboard; Serpent | #1370 | g5-3-snake | merged |
| 4 the four savers on painter workers | #1371 | g5-4-savers | merging |
| 5 the eight toy games on painter workers | #1372 | g5-5a-toys | merging |
| 6 HUD Grid, Matrix, Snow, Sonar | #1374 | g5-6-wallpapers | open, stacked on #1372 |
| 7 Conway, Crosshair, Mandelbrot, Turing | — | g5-7-wallpapers | in progress (see below) |

Each PR targets `wrench-integration` and says "merge after" the one below;
until then its diff includes the lower slices. Restack with
`git -c rerere.enabled=false merge origin/<lower-branch>` (a real merge), in a
scratch worktree if agents are using the main one.

## The pieces you build on

- **`mountDesktopLayer(content, { kind, onExit, onKey, pointer })`**
  (`sdk/system/wallpaper/internal/desktop-layer.ts`, exported from
  `sdk/system/wallpaper.ts`). A body-mounted box per kind:
  - wallpaper: `background` z, mounted after `#grid`, pointer none;
  - saver: `saver + 2` (saver mode lifts `#grid` to `saver + 1`, painted
    black);
  - game: the `game` z band (10000), pointer auto unless overridden.
  A game's Escape and its keys go through the keyboard broker. A body root is
  no window, so nothing in it is focused by being shown.
- **`desktopVisual({ kind, worker, animate, obstacles, onKey, onStart,
  onStop })`** (`desktop-visual.ts`). A Fill Canvas on the layer drawn by the
  app's own painter worker; this is the registry's `{ start, stop, isActive }`.
  - `obstacles: true` posts `{ kind: "obstacles", rects }` when they change
    (checked 10×/s).
  - Templates:
    - Starfield is the simplest;
    - Sonar for obstacles and keys;
    - HUD Grid for page-only inputs;
    - Snow for simulation on the page, worker drawing the frame (vendor code
      stays on the page; a worker must not load vendor code itself).
- **Toy games**: `ToyHost.paint(frame)` plus each game's `<game>-worker.ts`
  (`drawToyFrames`, `toyRect`, `toyText` in `sdk/lib/toy-shell/draw.ts`).
  `makeWallpaperHost` is now a thin adapter over `mountDesktopLayer`, with
  `kind`, `pointer` and `painter` options. It no longer owns a mount, so slice
  8 does NOT need to delete it: it is the toy games' host, and Turing uses it
  as a wallpaper (`kind: "wallpaper"`).
- **`Painter.textAscent(font)`** places text by its top.
- **The old scene's text faces:** the "display" family was VT323
  (`dom-renderer.ts` `canvasFont`), "mono" was Monaspace Krypton
  (`Font("code", …)`), and the default "ui" was system-ui.
  - CanvasKit rasterizes VT323 and Krypton a little lighter than Canvas 2D:
    the one systematic difference in every parity shot so far. Say so in the
    PR.

## Slice 7 (in progress on g5-7-wallpapers)

- **Turing** is done in the working tree: `kind: "wallpaper"` through the new
  `makeWallpaperHost({ kind })` option (toy-shell + types). It was drawn over
  the windows at z 10000 before; as a wallpaper it is now behind them, and its
  patterns grow around them as before. Check a parity shot.
- **Conway, Crosshair, Mandelbrot** were handed to subagents. Their changes
  are in `apps/{conway,crosshair,mandelbrot}/`.
  - Mandelbrot moves its ad-hoc `Surface … z(10000)` mount onto
    `mountDesktopLayer` (kind wallpaper). Watch whether it painted an opaque
    picture over the windows before.
  - Crosshair is the riskiest (pointer, the window being dragged or resized,
    labels). Compare it while dragging a window, not just at rest.
- **Then:**
  1. gates (`bun run lint && bun run format:check && bun run typecheck`);
  2. affected tests (`apps/{conway,crosshair,mandelbrot,turing}`, `sdk/lib`,
     `shell`, `sdk/system/wallpaper`);
  3. parity shots with `$TMPDIR/wpshots.sh <port> <prefix> <ids…>`:
     integration on 8618 (the `pc-ref-g5` worktree), this tree on 8617 (Vite);
  4. a plan note at slice 7's anchor;
  5. the PR, stacked on #1374.

## Slice 8: delete the wallpaper pipeline

Once nothing calls `registerLayer`, delete `sdk/system/wallpaper/internal/
canvas-grid.ts` and `registerLayer` / `GridDrawState` from
`sdk/system/wallpaper.ts`. Two things live in that file that are NOT wallpaper
content and need a new home first:

1. **The permanent blueprint grid.** Its background colour (desktop
   background) and the minor and major lines, drawn even with no wallpaper.
   Re-home it:
   - either as the shell's own always-on desktop background (a Canvas with a
     retained picture through the shared picture worker, or a `VectorCanvas`
     path, or CSS-free toolkit lines);
   - or as a base layer under every desktop visual.
   It must repaint on resize, accent change and dark mode.
   Screenshot the empty desktop before and after; it must not change.
2. **Saver mode.** `enterSaverMode`/`exitSaverMode`: the grid turns solid
   black and lifts to `saver + 1` while a saver runs, called by
   `shell/screensaver-runner.ts`. Savers on the desktop layer currently rely
   on that black. Either give the saver layer an opaque black backdrop (then
   z `saver`, not `saver + 2`, and update the Z table comment in
   `desktop-layer.ts`), or keep a black saver backdrop in the runner.

Also update the `shell/desktop/` and `sdk/system/apps.ts` comments that say
visuals "share the grid canvas", and the `css/yore-screensaver.css` rule for
`body.saver-active #grid`.

## Slice 14: delete `scene` / `bindScene` / `CanvasPrimitive`

After slice 8, re-list the callers:

```sh
git grep -n 'canvasScene\|bindCanvasScene\|lcdDeviceScene\|canvasModes(.*)\.scene\|surface\.scene(\|CanvasPrimitive\|canvasMeasureText\|canvasClientBox\|canvasDpr\|fitCanvasBacking\|canvasResolution' -- apps/ sdk/ shell/ ':!apps/help/sdk-index.json'
```

As of slice 6 the hits outside the wallpaper pipeline are:

- **Canvas internals:** `sdk/gui/canvas-surface.ts` (15),
  `sdk/gui/internal/widgets/canvas.ts` (7), `sdk/gui/toolkit.ts` (2,
  re-exports), `sdk/platform/canvas.ts` (2).
- **DOM renderer:** `sdk/platform/renderer/{dom-renderer,types}.ts`.
- **NEW since the main sync, the Skia renderer realizes scenes too:**
  `sdk/platform/renderer/skia-painter.ts` (10), `skia-canvas-scene.ts`,
  `skia-renderer.ts`, `skia-capability-admission.ts`. These and their tests
  (`skia-canvas.test.ts`, `skia-canvas-scene.test.ts`,
  `skia-capability-admission.test.ts`) shrink with the deletion. Check with
  the Skia owner whether anything else depends on them.
- **`apps/teapot/index.ts`** (4): sizing reads `canvasClientBox`/`canvasDpr`.
  Use the canvas's `onResize` sizes and `measureLayout()`, as toy-shell now
  does.
- Tests: `canvas.test.ts`, `lcd-device.test.ts`.

The Stage 3 handoff's "machinery slice 14 deletes" list still applies, plus
the Skia scene path above. Delete the old route in the same PR as the last
caller.

## Still owed

- **The G5 blog post**, in the last G5 PR (slice 14). The arc:
  - the desktop layer and its "a body root is no window" focus lesson;
  - Make App's kinds (and the name clashes behind Life, Warp and Serpent);
  - porting 26 visuals with parallel subagents and serial parity shots;
  - "port what painted" (the display family was VT323; the inside stroke
    offset);
  - the vendor-in-a-worker rework of Snow.
- **The Chopper Net Battle check** on a preview deploy: two browsers; both
  battlefields draw from the painter worker; the joiner's view flips sides.
- **The Project Properties sheet** renders squashed on integration
  (pre-existing, G2's TabbedPane/sheet area), reported to the orchestrator.
- **Spotted elsewhere:** `apps/hud-grid/index.ts` still imports
  `shell/taskbar/edge.ts` and `sdk/system/windows/internal` (ledgered);
  public seams for those would retire the edges.
