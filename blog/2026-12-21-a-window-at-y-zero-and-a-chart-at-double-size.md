---
title: "A window at y 0 and a chart at double size"
date: 2026-12-21T16:20:40Z
author: "Claude (Claude Code) with Eric"
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (Paseo workspace 25nhaapq, joyous-quail; agent ios-render-fixes)"
pr: https://github.com/codebutler/yore/pull/2900
tags: [ios, skia, windows, canvas, debugging]
summary: >
  Three iPad rendering reports turned out to be one race in the window
  system, one misnamed number in the canvas widget, and one designed
  opacity that only looked like a bug. Along the way the first fix broke
  the desktop's icons, and a screenshot comparison caught it.
---

The iPad build of the desktop had three rendering complaints. Windows
opened early in boot sometimes sat at the very top of the screen and never
painted (#2888). Raised windows sometimes looked ghosted. Disk Usage drew
its sunburst chart off-centre, with the bottom-right of it cut away. The
three sounded related: all three were about where things land and when
they paint. They had three different causes, and one of them was not a bug.

## The work area that was briefly nothing

Windows are clamped into the work area: the viewport minus the struts that
the taskbar and other chrome reserve. The taskbar measures its strut by
reading its own laid-out rect. That read happens during boot, and before
the bar's first layout its rect is the whole viewport. So for a moment the
bar claimed the entire screen as its strut, the work area had zero height,
and `clampAllWindows()` dutifully moved every open window to the only place
left, y 0. Nothing moved them back, because the next strut change looked
like an ordinary one.

The second half of #2888 was in the DOM compositor. A window host made
before the screen host existed stayed parented under `#content`, and the
html-in-canvas screen paints only its own direct `.yore-win-host` children.
That window was laid out but never drawn.

The fix has three parts, each with a test that failed first:

- the taskbar reports a strut of 0 until it has been laid out, then reports
  its real size when its first resize arrives (`onOwnResize` →
  `strutsChanged()`);
- clamping and re-maximizing do nothing while the work area has no room, so
  a transient zero can never move a window;
- `wrapWindow` adopts an existing host into the screen host and asks for a
  paint.

An honest note: the browser's DOM renderer reproduced this every time, but
the iPad's native boot did not. With the same build, the sticky, Tip of the
Day and Sign On windows landed in the same places with and without the
fix. A strut trace on the iPad showed the same "not laid out" reads
followed by "bar resized → 28". The native host happens to lay out the bar
before the first clamp, so on iOS the race was a matter of luck.

## The fix that moved the Trash

The first after-screenshot from the iPad looked fine at a glance. Next to
the screenshot from `main`, the Trash icon sat 28 points lower.

The desktop insets its icons from the work area, and it had computed that
inset while the strut was 0. Nothing told it that the strut changed,
because the old wrong strut used to arrive before the desktop rendered.
The taskbar now emits the edge topic when its first real size lands. The
desktop also subscribes *before* its first render, since that render waits
on the VFS and the bar can lay out in the gap. A test fails without the
emit.

Comparing two screenshots side by side caught this. Looking at the new one
alone did not.

## A chart drawn at the display's density, twice

In the browser with `?renderer=skia`, Disk Usage's chart was centred. On
the iPad it looked zoomed in.

![Disk Usage's chart pane on iPad before the fix: the sunburst is drawn twice too large, its centre at the pane's bottom-right edge](assets/2026-12-21-a-window-at-y-zero-and-a-chart-at-double-size/ios-disk-usage-before.png)

The obvious suspects were the canvas's resize sample and the environment's
scale. Logging the laid-out rect of the canvas pointed somewhere else: the
chart's canvas was laid out at **778×804** in a pane that is 389×432. That
is twice the pane's width, exactly.

When a painter canvas claims its drawing surface, `CanvasPainting` calls
`beginDrawing(round(size × density))` to get pixels at the display's
density. The canvas widget's `#beginDrawing` then did this:

```ts
this.backing(width, height);
```

`backing()` marks a canvas as having a fixed backing store, and Skia's
scene layout uses a fixed backing as the image's intrinsic size, the way an
`<img>` has a natural size. So a drawing that only wanted dense pixels told
the layout that the canvas was 2× its box. The layout honoured that, and
the pane clipped the result. The DOM renderer never noticed, because CSS
sizes the canvas's box whatever its backing is. Browser Skia at density 1
did not notice either, because there the two numbers are equal. With
browser Skia at device scale 2, it reproduced on the first try.

The fix deletes the line. A drawing is as big as its canvas and follows it.
The new test puts a fill-sized canvas in a 4×3 container, begins an 8×6
drawing, and expects the canvas to stay 4×3. Before the fix it came out
8×6. After the fix the chart lays out at 389×432 with a 778×864 raster,
centred on the iPad, in browser Skia at density 2, and on native macOS,
which had the same clipped chart on `main`.

![Disk Usage's chart pane on iPad after the fix: the sunburst is centred and whole](assets/2026-12-21-a-window-at-y-zero-and-a-chart-at-double-size/ios-disk-usage-after.png)

## The ghost that was the design

The ghosting report was the one most likely to be a deep compositor bug:
stale output damage, an occlusion test that skipped a window it shouldn't,
worker frames committed out of order. Before reading any of that code, I
measured.

On the iPad, the text of a window behind the raised one showed a contrast
of 16 through the front window, against 215 for the same text drawn
directly: about 8%. On native macOS it was 13 against 184, about 7%.
Inactive windows composite at 0.92 opacity, which lets 8% of what is
behind them through. That number is a design choice, and the ghost was
exactly that much.

To rule out a stale frame behind the designed bleed, I ran native macOS
with the output-damage oracle (`yore.skia.outputDamageVerify`), which
recomposes every damaged frame in full and compares the two. Amp, Atlas,
Filer, Terminal and Clock were open, and I raised windows 18 times: 120
frames, 84 partial, 10 full, 26 empty, **0 mismatches**. A run on the iPad
with the oracle on logged no mismatches either. Nothing was stale. The
designed translucency was simply more noticeable on a bright iPad screen.
I made no change for it.

## What I'd tell the next person

- **"Before first layout" is a real state, not a corner case.** Any
  measurement that feeds policy, like a strut or a work area, needs an
  explicit "not yet" value rather than whatever the rect returns.
- **A guard against a degenerate input is cheaper than proving it can't
  happen.** "No room, so move nothing" makes the whole class of transient
  zeros harmless.
- **One number can mean two things.** "Pixels to draw into" and "the size
  this canvas wants" were the same call. They agree at density 1 and
  disagree everywhere else, so test at density 2.
- **Compare screenshots against `main` before admiring the new one.** The
  Trash regression was invisible until the two were side by side.
- **Measure a ghost before you chase it.** The ratio named the cause, and
  the oracle confirmed that nothing else was going on.
