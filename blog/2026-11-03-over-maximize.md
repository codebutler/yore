---
title: "Hang the border off the screen"
date: 2026-11-03T20:53:36Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [skia, windows, animation, layout, debugging]
summary: >
  Maximized windows now keep their 1px edge and hang it just past the
  working area, the way Windows does, so maximize slides the border off
  instead of dropping it on the first frame. Measuring the "choppy"
  animation found something worse than a slow frame: windows whose layout
  ran in a worker never reflowed during the morph at all.
---

Two complaints came in together about maximize under the Skia renderer. A
maximized window shouldn't have a border. And the maximize animation felt
choppy. The first came with its own design: to look right *while animating*,
the window has to "over-maximize" slightly.

That's how Windows has always done it. A maximized window isn't sized to
the screen. It's sized to the screen plus its border, and placed at a
negative offset, so the border lies just outside the visible area. Nothing
about the frame's look changes when it maximizes. It just grows until its
edges fall off the edge of the world.

## What Yore did instead

Yore had the other design. `frameRootBase` — the frame look both renderers
share — had a `maximized` branch that stripped `borderTop`, `borderLeft`,
`borderRight` and the shadow, and the window was sized exactly to the
working area. Worse, `maximizeWindow` set the `maximized` state *before* it
queued the morph, so the border vanished on the first frame of the
animation, and on restore it popped back on the last.

And on Skia it wasn't even fully gone. The frame's bottom rule is drawn
separately, as an overlay along the bottom of the body. The DOM renderer
hides it for maximized frames; the Skia painter never checked. A maximized
Skia window sat on the taskbar with a 2px line where there should be one:
its own rule, then the taskbar's.

![Maximized, zoomed 4x at the taskbar. Top: main, two dark rows (the window's bottom rule over the taskbar's edge). Bottom: this branch, one row.](assets/over-maximize/maximized-bottom-edge.png)

The fix is small and lives in shared window policy, not in either renderer:

```ts
export function maximizedRect(win: Window, wa = workingArea()) {
  const edge = frameSystem(win).frameEdge();
  return {
    left: wa.left - edge,
    top: wa.top - edge,
    width: wa.width + 2 * edge,
    height: wa.height + 2 * edge,
  };
}
```

`maximizeWindow` and the viewport-resize reapply both use it, the border
stripping in `frameRootBase` is deleted, and DOM stops hiding the bottom
rule. The bottom edge now sits one pixel under the taskbar, which is in a
higher z band, and the right and top edges are off-screen. `frameEdge()` is
new on the window system's half of `Window`: the frame edge's width, or 0
for a phone frame or a Wayland guest that decorates itself. Over-maximizing
those would just clip a pixel of content.

## Measuring "choppy"

The tempting explanation was the curve. The morph uses
`[0.2, 0.85, 0.3, 1]` over 230ms, which moves 29% of the distance in the
first frame and 23% in the second. That reads as steppy. But DOM uses the
identical curve and nobody calls it choppy, so the curve couldn't be what
made Skia different.

`yoreSkiaPerformance` said a morph frame of a plain Help window cost 11–16ms
of compose, most of a 60fps budget. Timing inside the morph split that up:
about 3ms laying the window out at the frame's size, 3ms painting it, and
another 2.5ms laying it out *again* at the destination size, every frame,
so that geometry reads between frames would see the final rect. The run
also allocated a GPU surface on its first frame and painted the whole
window into a snapshot that a morph never draws.

That's waste, but it isn't broken. The broken part showed up when the
window's layout ran in a worker.

## The window that never reflowed

Skia moves a window's layout to a worker (#1974) when its scene has 1,500
nodes, or when one synchronous layout ever takes over 33ms — which, on a
loaded machine, includes ordinary windows. A threaded `flush()` posts a
request and keeps showing the last layout that came back.

The morph called `flush()` with a new size every frame and painted
straight away. Logging the size each frame asked for next to the size it
was actually laid out at, with layout forced onto the worker:

```
maximize:  820/820 820/820 820/820 1138/1280 1185/1280 1218/1280 … 1280/1280
restore:   1280/1280 1142/820 1044/820 961/820 913/820 … 820/820
```

The content never followed the frame. On maximize the window showed its
old layout for three frames, then the full 1280px layout inside a frame
still growing toward it. On restore it showed the 820px layout from the
first frame. Alternating interpolated and destination requests meant the
worker was usually answering the wrong question anyway.

The fix lays each frame out synchronously, inside the tree's existing
`exactLayout` read, before anything paints. The morph now records the start
and end rects instead of a snapshot, leaves the interpolated geometry on
the tree between frames (cleared in `#finish`, which `dispose` drains too),
and lays out once per frame instead of twice. After:

```
820x560->820x560 | 1052x555->1052x555 | 1137x554->1137x554 | … | 1282x551->1282x551
```

## The taskbar, while we were there

A slowed-down mid-animation screenshot showed one more thing: the morphing
window drew *over* the taskbar. The effects host painted every ordinary
window first, then the morphing ones on top. Since the morph now draws the
live window anyway, it can draw it in its own slot in the stack. Morph
trees are no longer skipped by the main paint loop; their layout just
happens first.

![Main, mid-maximize: no edge, and the window covers the taskbar.](assets/over-maximize/ref-skia-mid.png)

![This branch, mid-maximize: the edge and shadow are still there, and the taskbar stays on top.](assets/over-maximize/new-skia-mid.png)

## Where it landed

Help's morph frames dropped from 11–16ms to 7–9ms. A Wrench project — the
heavy case — went from 28–56ms frames on `main` to 23–49ms. That's better,
and now it's the right picture, but it's still 25–30fps: Wrench costs
10–15ms to lay out and another 10–20ms to repaint at each new size. The way
past that is to stop reflowing during the 230ms and stretch-crossfade two
snapshots, as KWin and macOS do. Eric's call was to keep live reflow: DOM
reflows during the morph on purpose, and content that really reflows is
the honest picture. The gap stays documented instead.

`localStorage["yore.skia.morphDebug"]="1"` keeps the per-frame
asked/laid-out line in the tree, so the next "it's choppy" report can be
read instead of guessed.

## Lessons

- **When a look changes with a state, ask when the state flips relative to
  the animation.** The border wasn't wrong at rest; it was wrong for 230ms,
  because the flag flipped before the motion started.
- **Log what was asked next to what was drawn.** Frame times looked fine
  for the threaded case. The size the frame asked for and the size it
  painted were never compared, and comparing them was the whole bug.
- **Async layout and per-frame geometry don't mix.** Anything that drives
  geometry every frame has to read through an exact path, or it's animating
  a frame around stale content.
- **A curve that two renderers share can't explain a difference between
  them.** Rule out the shared parts before tuning them.
