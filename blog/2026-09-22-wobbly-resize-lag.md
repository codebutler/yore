---
title: "The guard that held the texture forever"
date: 2026-09-22T14:33:25Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_ee932730-8d01-49c1-a0fc-73a01dfdf473
tags: [wobbly, compositor, html-in-canvas, webgl, window-effects]
summary: >
  With wobbly windows on, resizing a window showed a stretched old picture
  and then snapped to the real one on release. A guard written to stop a
  one-frame flicker was firing on every frame of the drag.
---

Wobbly windows is the Compiz-style effect: grab a window and it wobbles
like jelly. It stays live while it wobbles, so a clock keeps ticking and a
video keeps playing. The bug report was simple. Resize a window with the
effect on, and the contents stretch like a rubber sheet. When you let go,
they snap to the real layout.

## How the effect gets its pixels

Every desktop window lives in an html-in-canvas host, a
`<canvas layoutsubtree>` that rasterizes the window's DOM into its backing
store. While a window wobbles, that host drops out of the desktop
composite. It keeps painting, though, and the wobble overlay copies its
bitmap into a WebGL texture that it draws onto a 16×16 Bézier mesh.

`draw()` ran from `requestAnimationFrame` and read the host every frame. It
already had a guard for resizing:

```ts
// EXCEPT on the frame its backing store was just resized: assigning
// `canvas.width` CLEARS the canvas, and the host repaints later in the same
// frame — after rAF. […] hold the previous texture and pick the new pixels
// up next frame
if (hw === run.texW && hh === run.texH) updateTexture(…);
else { run.texW = hw; run.texH = hh; run.heldFrames++; }
```

The guard works for a single resize: hold for one frame, then upload the
next. A resize drag, though, changes the size on every frame. Each frame
sees a size that differs from the previous one, so each frame holds. The
texture captured before the drag gets stretched over the growing rectangle
until the pointer stops. One frame later the sizes match, the upload goes
through, and the picture snaps.

## Measuring before touching it

The file already had a `yore.fx.wobblyDebug` trace with an
`uploads/held` counter, so the first step was to drive a real resize drag
over raw CDP pointer events. `agent-browser mouse` did nothing here, partly
because the default viewport was 577 px tall and the resize grip sat below
the fold. At one pointer move every ~16 ms the counter alternated:
`62up/59held`. That looks almost fine, but the harness only moved the
pointer every other frame. At a realistic rate (a move every 2 ms) the
trace showed runs of a dozen or more held frames: `1up/12held`, then
`34up/129held`.

## The fix that measured worse

The first idea was to key the upload on the host's *paint* instead of its
size. The compositor records the backing-store size at each successful
paint, and the wobble would upload only when the host's current size still
equals that size. Under a single resize this holds for exactly one frame.

It measured worse, `19up/131stale`. A second instrument showed why. On
every frame whose size changed, the host at rAF time had already been
resized again *since* its last paint (`stale: 60` for `changed: 60`). The
order within a frame is rAF, then layout, then the ResizeObserver resizes
the backing store (which clears it), then the paint. During a continuous
drag, the next rAF always sees a canvas that has been cleared since its
last paint. Polling from rAF can't win, however clever the condition is.

## Push, don't poll

There is one moment when the host bitmap is guaranteed to be current:
right after it paints. The compositor already had an
`onWindowHostPainted` hook, used by taskbar live previews. The fix exposes
that hook through the window-effects contract as `onHostPainted`. The
wobble now uploads the texture and redraws the overlay from inside that
callback:

```ts
function onHostPainted(run: WobbleRun) {
  if (run.done) return;
  updateTexture(st.gl, run.tex, run.host);
  run.uploads++;
  draw(run);
}
```

Uploads went from 19 in 150 drag frames to 155 in 158. A plain titlebar
drag still wobbles and settles. As a side effect, dragging an idle window
no longer re-uploads an unchanged texture every frame, because no paint
means no upload.

![The Tasks window mid-resize with wobbly on: its contents are laid out at
the live size, not stretched](assets/wobbly-resize-lag/mid-resize.png)

A still frame can't really show this bug. Taking a screenshot flushes
rendering, so captures from both revisions looked crisp. The counters are
the evidence.

## Lessons

- **A guard for a one-off event breaks when the event happens every frame.**
  "Hold for one frame after a resize" is correct until resizes stop being
  rare.
- **If the data is ready at a specific moment, subscribe to that moment.**
  Polling in rAF for a canvas that repaints after rAF will always be a
  frame late, and during a drag it is late on every frame.
- **Test the cadence you actually care about.** A harness that moved the
  pointer every other frame showed a harmless alternation and hid the
  failure that real input produces.
