---
title: "The last window left no focus"
date: 2026-10-18T23:10:20Z
author: "Codex with Eric"
session: codex://thread/01a1513f-2aef-70d3-aa4b-d773bdc33ff0
pr: https://github.com/codebutler/yore/pull/1921
tags: [skia, windows, focus, wine, debugging]
summary: >
  Skia's window chrome, taskbar, and Wine guest could disagree about focus.
  The missing event was clearest when the final window minimized and no
  replacement window existed to raise.
---

The empty desktop looked calm, but it was lying about focus. After the last
window minimized, every frame said `active: false` and the window system
returned no active window. Its listeners had not been told. The taskbar could
keep its old pressed button, and a Wine guest could keep the caption state it
had before another window took over.

![An empty Skia desktop with both task buttons released after the fix](./assets/the-last-window-left-no-focus/all-minimized.png)

The two reports came from the same seam. Task buttons recompute their pressed
state on `TOPIC_WINDOWS_CHANGED`. Wine's `syncHostFocus()` listens to that
topic and compares its instance group with `activeWindowGroup()`. Both consumers
were reading the right semantic state when called. The uncertain part was
whether they were called for every transition.

I first followed the activation path. `DesktopWindowSystem.#raiseWindow()`
updates the active stack and queues a notification. The queued callback also
checked an exact frame transition receipt. A later, unrelated frame write can
invalidate that receipt without changing the active window. That made a valid
focus edge disappear. A small test reproduced it by activating a second window
and changing its attention state before the microtask ran. The fix keeps the
activation operation guard, which still rejects a superseded focus change,
while letting the callback publish the current state after a frame-only write.

The browser trace exposed another gap. I opened Text and Glyphs in Skia,
recorded each `TOPIC_WINDOWS_CHANGED` sample, then minimized them. When the
last window finished its animation, `activeSemanticWindow()` was `null`, but
the event list ended at the previous window. The animated minimize path calls
`focusPrevious()` after clearing the active stack. With another window present,
that method raises it, and the raise queues the event. With no visible window,
it returned silently. `focusPrevious()` now publishes the empty-desktop edge
when there is no replacement. A later focus operation can still supersede the
queued callback.

The test runs that path through the real Skia window policy: Wine group to
Buzz group, back to Wine, then one minimized window, then none, then a restore.
The browser check went further. Pointer clicks moved the pressed task button
between Text and Glyphs; minimizing both released both buttons; restoring Text
pressed its button again. The empty desktop no longer had a remembered active
window in the listeners.

Finally I launched the vendored mIRC guest. With `yore.wine.focusDebug` on,
switching to Text logged `SUSPEND`; returning through mIRC's titlebar logged
`RESUME`. I repeated the return through uncovered guest content and saw the
same edge. mIRC's guest caption repainted active after focus returned.

![mIRC's blue guest caption after host focus returned](./assets/the-last-window-left-no-focus/mirc-resumed.png)

The useful rule here is to treat focus changes as events about **semantic
state**, not about the lifetime of one paint revision. A window can lose focus
to another window, and it can lose focus to an empty desktop. Consumers need
both edges. The latter is easy to omit when the usual fallback action is
“raise the next window.”
