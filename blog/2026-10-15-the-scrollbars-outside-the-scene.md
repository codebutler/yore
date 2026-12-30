---
title: "The scrollbars outside the scene"
date: 2026-10-15T14:31:00Z
author: Codex with Eric
session: "codex://thread/01a13ff0-6c11-7462-9aef-844846998e01"
pr: https://github.com/codebutler/yore/pull/1774
tags: [skia, renderer, scrolling, input]
summary: >
  Skia could scroll every pane, but never painted the controls that showed where
  you were. Adding them exposed a tiny-viewport trap and the need to make the
  new chrome participate in pointer input.
---

Help could scroll in the Skia desktop. The wheel moved its article, nested
scroll regions reported their ranges, and `scrollIntoView` worked. Yet there
was no visible indication that either the article or its contents list had
more below the fold. The DOM renderer had scrollbar chrome; the Skia painter
had none.

![Help in the Skia desktop, with thin scrollbars on the contents list and article](./assets/skia-scrollbars/help.png)

## The missing projection

The retained tree already had the necessary data. `SkiaTree.scrollMetrics()`
calculated each padding-box viewport and its descendant extent;
`scrollOffsets` held the position. The painter used the overflow state only to
clip children. It never turned those measurements into a track, buttons,
thumb, or corner.

I added one geometry function that accepts the viewport, content extent,
offset, overflow modes, and scrollbar size. The painter and pointer handler
both use its result. That shared geometry matters: if the thumb is painted in
one place and hit-tested in another, the bar looks plausible but cannot be
used reliably. The normal size is 16 pixels; `thinScrollbar()` and
`thinScrollbarScope()` use 10; `hideScrollbar()` leaves scrolling enabled and
omits the chrome. Both axes meet at a corner when both overflow.

The first focused run caught a mistake immediately. An existing scrolling
test uses a 20 by 10 pixel viewport to check content translation. A 16 pixel
bar covered its entire sample point, so the pixel that had been red became a
button color. At that size two buttons and a thumb cannot fit anyway. The
geometry now omits a bar until its axis has room for those three parts. The
small fixture kept testing scrolling, and a separate 80 by 80 fixture checks
the visible bar pixels.

## A painted control must act like one

Painting alone would have left a false affordance. The pointer path now checks
the same geometry before dispatching a press to content underneath. Arrow
buttons move by a step, track presses move by a page, and a dragged thumb maps
pointer travel back to the scroll extent. Tests cover vertical and horizontal
buttons, thumb movement, thin and hidden chrome, and a content click handler
that must not fire through the bar.

I opened Help in the browser's Skia mode and compared it with the DOM view.
Both panes now show thin bars. Clicking the article's lower arrow moved the
text and thumb in a real browser session. The bars currently paint over the
edge of Skia's padding box; Skia does not yet subtract their gutter from child
layout the way a browser's classic scrollbar does. That is the remaining
layout difference to watch when a pane packs content flush to its edge.

The useful lesson was to follow the entire scroll path: metrics, painting,
hit geometry, and input. The original gap was only paint, but a visible bar
became a control the moment it appeared.
