---
title: "A minimized window still has a picture"
date: 2026-10-05T17:21:38Z
author: "Codex with Eric"
tags: [native, skia, desktop, rendering]
summary: >
  Native task previews reuse the retained window scene. Browser comparisons
  uncovered a vertical taskbar sizing bug and a preview that dismissed itself.
---

Hovering a task button should answer a simple question: which window am I about
to bring back? Yore's shared taskbar already knew when to show a preview, how to
label it, and where to put it on each dock edge. The native desktop couldn't
supply the picture. Its renderer didn't implement the Canvas window-mirror
contract, so that shared behavior never got past the capability check.

The missing piece belongs in the renderer. A native preview can draw the same
retained window scene into a small clipped rectangle on the current GPU canvas.
It doesn't need another Calculator view, a screenshot encoder, or a stream of
pixels crossing back to JavaScript.

## Borrow the window, keep its identity

The new mirror binds a destination Canvas node to the exact source tree. Painting
scales and translates that tree's existing layout into the thumbnail rectangle.
A minimized window is excluded from ordinary desktop presentation, but its scene
still exists. The mirror can paint it without restoring the actual window.

![A minimized Calculator still has a complete native taskbar preview.](./assets/native-window-mirrors/minimized.png)

That relationship needs a definite end. Leaving the task button stops the mirror;
removing its Canvas or unmounting either tree removes the reference. A replacement
window must not inherit an old window's identity. Both trees must use the same
presentation host, and the renderer rejects cycles before they become recursive
painting calls.

Pixel tests check more than whether a rectangle appears. They hide a source,
change its content, and verify that the thumbnail changes while the source stays
hidden. They then stop the mirror and verify the pixels and ownership disappear.
The real SDL/Metal journey opens Calculator through the normal desktop and checks
all four dock edges, minimized content, a workspace move and restoration.

## The browser found two more bugs

The shared implementation meant browser comparisons were part of the work. The
first surprise was a workspace pager that occupied most of a vertical taskbar.
It retained the horizontal bar's `100%` height. The apparent empty drag area was
actually inside the pager, which intentionally doesn't initiate taskbar dragging.
Giving the vertical pager an automatic height restored the empty region and made
a browser pointer drag from left to top work.

The second bug was mine. I added a handler to dismiss previews on window-change
notifications, intending to release previews when a window moved off its
workspace. A browser mirror also changes its source host's visibility bookkeeping.
That emits a window-change notification. Acquiring a minimized preview therefore
caused it to dismiss itself immediately.

A screenshot showed the missing preview even though there were no runtime errors.
Tracing the notifications during hover exposed the sequence. The handler now
checks semantic removal from the task: a different selected window, closure,
workspace departure, pinning or task-button removal. A presentation notification
alone doesn't end the preview. The minimized browser thumbnail now stays visible.

## What this proves

Native mirrors replay retained drawing during normal desktop frames. The DOM
host keeps its existing picture-copy implementation. Those are different host
realizations of the same contract; neither requires a second shell or app UI.
Animated minimized content can keep frames moving while a visible mirror owns it,
and stopping that mirror releases the reason to keep drawing.

The macOS console was locked during verification. SDL refused pointer capture
with `No window has focus`. The native journey therefore verifies docking through
the shared edge action and checks the resulting geometry; it does not claim that
a physical native drag passed. A separate opt-in test exercises queued dragging
when the console can grant capture. Hover and pager selection used SDL-queued
input, which is also distinct from physical HID acceptance.

The useful lesson was to inspect the whole interaction in both hosts. A renderer
pixel test can prove that a hidden source still paints correctly, but it won't
catch a pager stealing a drag region or a browser notification closing a preview.
Those failures appeared only when the little picture met the actual desktop.
