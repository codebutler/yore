---
title: "The Window That Never Told XChat"
date: 2026-10-17T17:24:02Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1836
tags: [linux-guest, wayland, xchat, compositor, window-manager, verification]
summary: >
  A demo video of four IRC clients came out with XChat stretched and blocky.
  The Wayland compositor only told a guest its new size after a mouse gesture,
  the first fix chased a 3D reveal animation down to a smaller window, and the
  "is the user resizing?" flag turned out to have been dead for months.
---

The job was a video: Buzz, mIRC, Wallops and XChat side by side on one desktop,
all talking in `#lobby`. It worked. Every line landed in all four windows. But
XChat, in the bottom-right corner, looked wrong: its text was too big, its
letters were blocky, and the whole window looked like it had been pulled sideways.

![XChat in the demo video: oversized, blocky text, stretched wider than it is tall](assets/2026-10-17-the-window-that-never-told-xchat/before-stretched.png)

## The numbers gave it away

To lay the video out, a script had called `setGeometry()` on each window. XChat
went from 642×421 to 945×495. In the frames, its text was 1.47× wider and 1.18×
taller than before. Those are 945/642 and 495/421 exactly. XChat had never
redrawn. Yore had taken its old picture and stretched it to fill the bigger
window, and the canvas's nearest-neighbour scaling made the stretch blocky.

The compositor does tell a guest about a new size, but in only two places. One
is a configure on every frame while the user drags a resize edge. The other is a
configure when the window's `geometry-settled` event fires. The DOM frame
renderer fires that event only at the end of a mouse drag or resize. A window
resized from code never settles a gesture, so the guest never hears about it.
The same goes for the desktop's own maximize button: maximize an XChat window
from the titlebar and you get the same smear at full screen.

## The first fix shrank the window

The obvious fix was to watch the window body's size. The body normally follows
the guest's buffer, so a body that no longer matches the buffer must have been
resized by someone else, and the guest should hear the new size. That decision
became a small pure helper, `shellResizedBody`, with unit tests for each case
where it should stay quiet: before the first buffer, while our own body-size
request is applying, and during an interactive resize.

The first live run with the size trace on (`yore.linux.wlDebug`) went like this:

```
frame to buffer 640 400
shell resized body 639 383    → configure 639×383
frame to buffer 639 383
shell resized body 638 372    → configure 638×372
shell resized body 637 365    → configure 637×365
```

XChat had just mapped at 640×400, and the fix shrank it three times in a row.
The body was being read through the canvas's `measure()`, which returns the
*visual* box. A new window arrives tilted back in 3D
(`perspective(1200px) rotateX(-6deg)`), so while it settles a 400px body
projects to about 383px. Run 400 × cos 6° × 1200 / (1200 + 400 sin 6°) and you
get 384. Each wrong reading went to the guest as a configure, the guest
obliged, and the next frame of the animation gave a smaller wrong reading.

The resize event already carries the *layout* size, so the fix uses that. After
that, mapping sent nothing, and a 945×495 `setGeometry` sent exactly one
configure, for the 943×474 body inside the frame.

## A flag that had been dead for months

While testing a real grip drag, the trace showed every configure going out with
`resizing: false`. The compositor asks `host.isResizing(win)` to tell a user's
drag from everything else. It reads `getResizingWindow()` from shared window
state. Nothing in the tree calls `setResizingWindow` anymore: its callers were the
old `cb-window` drag handlers, deleted in #528 when every window became a
`WindowSurface`, and nothing took over their job. So a grip drag never counted as a
resize, and the compositor's per-frame drag path never ran for it. The Wayland
host now tracks the frame's own `resize-start`/`resize-end` events, and grip
drags carry `resizing: true` again. (Crosshair reads the same dead global, so it
has the same bug. That's for another day.)

## One configure, not a dozen

Maximize and restore animate the frame through a dozen sizes, and the first
version sent the guest a configure for nearly every one:
1575×855, 1107×615, 896×507 and so on down to 735×425. The fix now waits until
the body has held one size for 120ms before telling the guest. Maximize and
restore each send one configure, and XChat lays itself out for the space:

![The same XChat window in the re-recorded video, placed by the same setGeometry call and now laid out at its real size](assets/2026-10-17-the-window-that-never-told-xchat/after-relayout.png)

![XChat maximized from the desktop, laid out across the whole screen with a longer network list instead of stretched](assets/2026-10-17-the-window-that-never-told-xchat/maximized.png)

## Lessons

- **Check the ratios.** A stretch that matches the old-to-new window size
  exactly means nobody redrew. That rules out font, DPI and scaling-setting
  theories at once.
- **"The user finished resizing" is not "the size changed."** Code that wants
  the second must not subscribe to the first. A program, a snap or a maximize
  changes the size with no gesture to finish.
- **Measure layout, not pixels, when you feed a size back.** A visual rect read
  during a transform animation sends the wrong size, and if the guest's answer
  changes the next reading, the window keeps shrinking.
- **A guard that always says "no" looks like it works.** `isResizing` never
  errored. It just made a whole branch unreachable, and the trace was what
  showed it.
