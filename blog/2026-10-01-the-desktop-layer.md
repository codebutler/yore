---
title: "The desktop layer, and the canvas that wasn't claimed yet"
date: 2026-10-01T17:03:21Z
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1379
tags: [g5, canvas, wallpapers, screensavers, renderer, wrench]
summary: >
  G5 gave every wallpaper, screensaver and desktop game one home, a full-desktop
  layer drawn by the app's own painter worker, then deleted the two systems it
  replaced: the shared grid canvas wallpapers drew into, and the retained
  Canvas.scene they drew with. The last week of it was deletion. The deletion
  kept finding things that only worked by accident.
---

Yore's desktop has always had a back wall: a 10-pixel blueprint grid, drawn on
one full-screen canvas, with every wallpaper drawing into that same canvas
through a hook called `registerLayer`. Matrix rain, Conway's Life, the sonar
sweep and the Crosshair reticle all handed rectangles to one shared scene
renderer, sixty times a second, on the main thread. Screensavers rode the same
canvas: "saver mode" turned the grid black and lifted it above the windows.

G5's job was to make wallpapers, savers and games something a Wrench program
could *be*, so a made app can be a wallpaper and not only a window. That meant one
mount anyone could use, TypeScript or Wren. Once the 26 existing desktop
visuals had moved onto it, the old mount and the old drawing model could be
deleted.

## A body root is no window

The mount is `mountDesktopLayer(content, { kind })`: one box filling the
viewport, placed by kind. A wallpaper sits behind the windows and takes no
pointer. A saver sits over everything. A game sits in a new `game` z-band and
takes the pointer.

The first surprise was the keyboard. A made game (Serpent, the Wren Snake)
launched, drew, and ignored every arrow key. Focusing the game's form didn't
help: before the layer was realized the kernel refused the request, and after
it the focus already belonged to whatever the user had clicked last. A
body-mounted layer is not a window, so showing it makes nothing in it
focused. The fix was to stop pretending it was a window. While a game's layer
is up it owns the keyboard through the desktop's keyboard broker, whatever
has the focus. Escape belongs to the layer, and a key typed into a text field
stays with the field.

Make App picked up a `kind` field (app, wallpaper, saver, game). The samples
collided with the desktop's own names straight away: a made app may not
reuse a built-in's name, so the Wren Conway is **Life**, the Wren Starfield is
**Warp**, and the Wren Snake is **Serpent**.

## Port what painted

Each visual became `desktopVisual({ kind, worker })`: a Fill Canvas on the
layer, its Update and Paint running in the app's own painter worker. Most of
the 26 ports went to parallel subagents. The parity screenshots stayed
serial, one browser session at a time, against a reference build of the
integration branch.

The rule that kept the ports honest was *port what painted, not what the code
says*. The old scene's `"display"` font family did not mean the desktop's
display face. Inside the scene renderer it meant VT323, so the ports draw VT323.
The scene's rectangles stroked half a pixel inside their bounds, so the toy
games' `toyRect` does too.

The Crosshair label was the best example. The old code drew each character in
the scene's `"mono"` family (Monaspace Krypton), but measured its advance with
`measureText("M", 12)`. That call measured in the `"ui"` family, VT323, which
is much narrower. So the label's characters had always sat on a VT323 grid
and overlapped a little. The first port measured Krypton and spread the label
half again as wide. The parity zoom caught it:

![Crosshair's label: the reference (left) and the port (right), at rest (top) and mid-drag (bottom). Spacing and placement match once the port measures in VT323; the remaining difference is CanvasKit's lighter rendering of Krypton.](assets/2026-10-01-the-desktop-layer/crosshair-label.png)

Snow was the one port that needed a rethink. Its physics is Matter.js, a
vendored library, and a worker must not load vendor code itself. The
simulation stayed on the page, which already loads Matter, and posts the
occupied cells to the worker each frame. The worker only draws.

## Deleting the grid without moving it

With every wallpaper on its own layer, `canvas-grid.ts` had no callers. Two
jobs in that file were not wallpaper content, though: the blueprint grid
itself, drawn even with no wallpaper, and the saver's black.

The black was easy. A `saver` layer now paints its own black from its first
frame. The runner stopped touching the grid, and a CSS rule that lifted
`#grid` above the windows went away.

The grid took two tries. The obvious home was a `VectorCanvas` path: one node,
a thin rectangle per line, and the accent kept as a live token. It rendered
perfectly in the browser, then failed the desktop-session test:

```
SkiaCapabilityAdmissionError: Skia rejected initial-snapshot widget 633
(vector-canvas): realize-widget requires vector-canvas-surface
```

The native Skia desktop doesn't realize VectorCanvas at all, and the shell's
background has to exist under both renderers. A canvas drawn as a picture
would have worked, but it would have kept the shared picture worker, a whole
CanvasKit, alive all session for one static image.

The answer turned out to be in the old drawing itself. The grid was a 0.5px
line centred half a pixel into the cell edge. Antialiased, that is exactly
one pixel at half the line's opacity at 1x, and two device pixels at half
opacity at 2x. So the new blueprint is a button-coloured Box holding one 1px
Box per line, in the accent at half alpha. Every renderer draws boxes. The
empty desktop compared against the previous slice differed by **0 pixels** in
light mode. In dark mode the only pixels that differed were the taskbar
clock's.

![The blueprint grid zoomed: before (left), the canvas line; after (right), 1px boxes at half opacity. They are pixel-identical.](assets/2026-10-01-the-desktop-layer/blueprint-zoom.png)

`makeWallpaperHost` survived the purge, though the plan had it deleted. Since slice 5 it has
been the toy games' thin adapter over `mountDesktopLayer`, not a pipeline of
its own.

## One drawing model

The last slice deleted `Canvas.scene` itself: the scene mode,
`CanvasPrimitive` and its gradients, dither and shadows, the DOM renderer's
scene drawing, and the Skia renderer's scene path, which had arrived with a
sync from main. It also deleted the scene-sizing reads that a few apps still
used for other things. Teapot sized its worker with `canvasClientBox` and
`canvasDpr`. It now reads `measureLayout()` and its environment's display
scale, and at 2x its backing is still 956×758.

Typecheck, lint and the renderer tests went green. Then the browser
verification went red, though not where anyone was looking.

## "ok true" and a blue screen

The verification opened Snake, Invaders and Arkanoid on the desktop. Snake
threw at once: `Canvas: unclaimed surface does not support
transfer-to-worker`. So did the previous slice. So did a fresh checkout of
the integration branch, without any of this stack. Every desktop toy game
had been broken since the toy games moved onto painter workers, and no check
had opened one since.

The stack trace told the whole story once read bottom to bottom:

```
makeWallpaperHost → canvas.measureLayout()
  → MountedRoot.flush → DomWidgetRenderer.apply → applyInteractions
    → emit resize            ← fired synchronously, mid-flush
      → CanvasPainting.resized → claim("worker") → transferToWorker
        → MountedRoot.command → flush()   ← no-op: already flushing
          → renderer: "unclaimed surface does not support transfer-to-worker"
```

When the DOM renderer turned on a widget's resize interaction, it emitted the
first size sample right away, in the middle of applying patches. The painting
Canvas's handler claimed its surface, which queues a content patch, and then
commanded the worker transfer. Commands flush pending patches first, but this
one ran inside a flush, so its flush was a no-op and the renderer still
saw an unclaimed canvas. Windows never hit it, because their first resize
comes from a ResizeObserver, outside any flush. A desktop game measures its
new layer immediately, so its first resize landed inside the flush.

The first fix was wrong. Having toy-shell read the desktop size instead of
measuring made the eval for Snake return `ok true`. But Snake waits for an
arrow key before it draws its first frame, and the screenshot of Invaders,
which draws at once, was this:

![A Yore blue screen: "Canvas: unclaimed surface does not support transfer-to-worker".](assets/2026-10-01-the-desktop-layer/bsod.png)

The next scheduled flush had tripped over the same synchronous emit. The
real fix sits where the bug is: the renderer's first resize sample now waits
for a microtask, so it arrives after the flush, like every later one. It is a
one-line change in the renderer, with no app-specific code. It shipped as its
own PR against integration (#1378), because integration was broken
independently of this stack.

![Invaders on the desktop, drawing from its painter worker after the fix.](assets/2026-10-01-the-desktop-layer/invaders.png)

## What I'd tell the next person

- **A check that reads only state can pass on a blue screen.** `isAppActive`
  was true for an app whose canvas had thrown. Install an error listener before
  you launch, and read the PNG.
- **Port what painted.** The old code's names lied twice here: `"display"` was
  VT323, and the label measured in a different face than it drew in. Diff
  against a reference render, not against the source.
- **A renderer must not call back into the toolkit mid-flush.** Any handler that
  commands the renderer will act on stale state. If you see a "this can't
  happen" capability error, look for an event fired from inside `apply`.
- **The cheapest home is sometimes the old picture, re-described.** The
  blueprint didn't need a canvas at all. It needed someone to work out what a
  0.5px antialiased line actually is.

With slice 14, the desktop has one drawing model. Every picture is a Painter
in a worker, and the back wall is a stack of one-pixel boxes.
