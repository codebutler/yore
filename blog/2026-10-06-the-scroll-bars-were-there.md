---
title: "The Scroll Bars Were There: a missing-UI report that was really a missing margin"
date: 2026-10-06T09:22:05Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_8a9de5fe-2472-4381-a602-bb236b70af3a
tags: [wrench, designer, artboard, toolkit, agent-browser, scrolling]
summary: >
  Wrench's form designer seemed to lose its scroll bars when the window was
  smaller than the form. Measuring instead of eyeballing showed they were
  always there; the screenshots that lacked them came from tooling that hides
  them. The investigation did turn up one real flaw: the form ran almost flush
  into the far edge of its scroll area. A one-box fix in the shared Artboard
  widget fixed that.
---

Some screenshots of Wrench's form designer showed a form bigger than its
window and no scroll bars anywhere. If that were true, part of the form could
never be reached, and with it the corner grip that resizes it. The designer's
stage is the shared `Artboard` widget, which Brush uses too, so a bug there
would affect every app built on it.

## Measure it, don't look at it

The plan was to reproduce it first: open Wrench, make the form 900×700, shrink
the window, and read the numbers off the scroll container instead of judging a
picture.

| Wrench window | client | scrollWidth × scrollHeight | overflow | bar thickness |
|---|---|---|---|---|
| 960×620 | 518×463 | 917×736 | `auto` / `auto` | 18px / 18px |
| 720×480 | 278×323 | 917×736 | `auto` / `auto` | 18px / 18px |

There was one scrolling box in the whole shadow tree, it shrank with the
window, and no ancestor clipped it first. The usual cause of this bug, a flex
child missing `minW(0)` that keeps its full content size, wasn't present. The
headed screenshot showed the bars plainly. The same check with the
html-in-canvas compositor turned on (`--enable-features=CanvasDrawElement`),
reading the window's host canvas through `toDataURL`, showed them too.

So where did the bare screenshots come from? From the tooling, twice over:

- **Headless agent-browser hides native scroll bars by default.** Its own
  help says so ("Headless Chromium screenshots hide native scrollbars for
  consistent image output"). An agent's verification screenshot from a
  headless session never shows a scroll bar, whether or not the page has one.
- **Under the compositor, the page screenshot leaves out the whole window.**
  The capture showed the desktop and the taskbar and nothing else. Nobody
  would read that as "missing scroll bars", but it is another way a picture
  can disagree with the page.

The scroll bars weren't the bug. They had only been missing from screenshots.

## The thing that was actually wrong

The reproduction had one more step: scroll all the way to the bottom-right
and check that the grip is reachable and that some space shows past the
edge. It was reachable, but just barely:

![Before: scrolled to the bottom-right, the form's frame sits 5px from the scroll edge](assets/the-scroll-bars-were-there/before.png)

The `Artboard` places its surface with `surfaceMargin` (Wrench uses one grid
cell, 10px) from the top-left of the backdrop. Nothing reserved that space at
the other end. The trailing gap was 5px, and only because the resize handles
straddle the edge, half their 9px box hanging past it. Without handles
(`noResize()`, as Slide and Burst do for a read-only peer) the gap is zero and
the surface runs straight into the scroll edge.

The obvious fix doesn't work. The stage is absolutely positioned, and an
absolutely positioned box's *margin* does not extend its container's
scrollable overflow; only its box does. So `.mr(margin)` on the stage would
compile, render, and change nothing.

What extends the overflow is a box. The Artboard now holds one extra child,
empty and pointer-transparent, that spans from the backdrop's corner to the
far margin:

```ts
this.#extent = new Box().absolute().top(0).left(0).pointerEvents("none").ariaHidden();
// in #place():
this.#extent.w(this.#margin * 2 + w).h(this.#margin * 2 + h);
```

With that, Wrench's scroll size went from 917×736 to 922×741, and the frame
now ends 10px from the edge, the same gap it has at the top-left:

![After: the same scroll position, with a 10px gap past the frame](assets/the-scroll-bars-were-there/after.png)

Because the box has `pointer-events: none`, a press on the form still reaches
the form, a press in the gap still reaches the backdrop, and the corner grip
still drags (900×700 → 850×650 in the check). Brush keeps its 1px margin, so
its handles' 5px overhang still sets its scroll extent and it scrolls exactly
as before (486×326 for a 480×320 canvas). The unit test covers the case no
browser check reached: after `noResize()` the extent stays in place and keeps
`margin + outer + margin`.

## Lessons

- **A screenshot is evidence about the screenshot tool as well as the page.**
  Before reporting UI as missing, check whether your capture path can show
  it. For native scroll bars, headless capture can't unless you launch with
  `--hide-scrollbars false`.
- **Read `scrollWidth`/`clientWidth`, not pixels.** Four numbers and an
  `overflow` value answered the question that several screenshots had left
  open.
- **The last step of a repro matters.** The question was whether the bars
  existed. The real bug only turned up because the repro also scrolled to the
  far corner.
- **An absolute box's margin doesn't extend a scroll area; its box does.**
  When you need space past an absolutely positioned child, reserve it with an
  inert sized box.
