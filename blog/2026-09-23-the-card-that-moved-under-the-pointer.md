---
title: "The card that moved under the pointer"
date: 2026-09-23T01:37:12Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_f409fe4d-0ec1-4f62-be18-4337c43e26ae
pr: https://github.com/codebutler/yore/pull/1064
tags: [slide, artboard, design-surface, toolkit, verification]
summary: >
  Slide's author card moved onto the shared Artboard and gained HyperCard's
  Stack Info ▸ Resize as drag handles. Every probe passed except one: a text
  box drawn at y=320 landed at y=340. The card was scrolling itself 20px
  between the press and the drag.
---

Brush paints on an `Artboard`, and so does Wrench's form designer: a sunken,
scrollable backdrop with the document at its real size and grips on the right
edge, bottom edge and corner. Slide didn't. Its card sat centred on a
tinted stage with 20px of padding, and the stack size (640 × 400 unless the
file said otherwise) could not be changed at all. This session moved Slide
onto the same widget, and made the grips do what HyperCard's Stack Info ▸
Resize did.

## A base that wasn't quite the base

The branch came off `wrench-integration`, which was supposed to carry Slide's
S5 shape: the DesignSurface author view, the old renderer-owned author path
deleted. It did. What it didn't carry were S5's *later* commits: text and
paint finished before Play and undo, an open edit kept across a collab
replace, and #1060's rule that a YoreLink peer stays read-only until a
verified host is connected. The resize work needed that last one, because a
peer must not be able to resize a stack.

Merging the S5 branch pulled a main merge along with it: twenty conflicted
files, including a property grid another agent was working in. That merge
was aborted. A cherry-pick of #1060 didn't go cleanly either. It had been
written against the old toolbar of per-tool buttons, and F3 had since replaced
those with a `ToolPalette`. What worked was taking Slide's files from the S5
tip and re-applying F3's palette by hand. #1060 disabled each authoring
button; the palette doesn't expose per-cell disabled state, so the whole
palette goes `inert` for a read-only peer instead. Its cells don't dim, and
the read-only banner says why.

`Artboard.surfaceMargin` (the gap between the bevel and the surface) was on
another open branch, so its one commit was cherry-picked on its own rather
than merging 104 commits of Wrench.

## The move

The code change is short. The centring `Box` with its padding and tinted
background went away. The `DesignSurface` now paints the card itself (input
colour, a 1px ring and the old drop shadow, all paint, so its box stays
exactly the stack size) and sits in an Artboard 20px from the bevel:

```ts
const root = new Artboard()
  .surfaceMargin(CARD_MARGIN)
  .surface(surface)
  .bindSize(size)
  .onSurfaceResize((change) => stackResized(change));
```

The handles are `resizable({ snap: 10, min: 160×120, max: 1920×1200 })`,
switched off for a read-only peer. The Artboard's dashed outline is the
preview and the status bar reads the size out while you drag. On commit the
driver calls a pure `resizeStack()` and the usual `changed()`, so the resize
is one undo step. YoreLink already published `width`/`height` in the stack's
meta, so peers get the new size with no extra code. Objects keep their
coordinates; the surface clips what falls outside, exactly as before. Play
was already content-sized from `stack.width × stack.height`, so it just works.

![Slide before: the card centred on a tinted stage](assets/2026-09-23-the-card-that-moved-under-the-pointer/before.png)

![Slide after: the card top-left on the sunken Artboard backdrop](assets/2026-09-23-the-card-that-moved-under-the-pointer/after.png)

A pixel diff of the two windows outside the stage region came back 0 of
104,988 pixels in both light and dark mode. Only the backdrop changed.

![Dragging the corner handle: a dashed outline and "830 × 260" in the status bar](assets/2026-09-23-the-card-that-moved-under-the-pointer/resize.png)

## Twenty pixels

The gesture pass was the part that mattered. The goal was to grow the card
past the window, scroll the Artboard, and then create, move, resize, edit
and paint through real CDP mouse events, comparing every result against the
pointer's position on the card. Move, resize and text edit all landed
exactly. Create did not: a text box dragged from card (300, 320) came out at
y = 315 in one run and y = 340 in another. x was always exact.

The same probe on the reference build was exact, so this was a regression,
not harness noise. Counting scroll containers settled it. Before the drag,
the Artboard's `scrollTop` was 0. After it, 20: exactly the card margin.

`DesignSurface`'s press handler calls `this.focus()`. The surface is focusable
(`tabIndex(0)`), and focusing an element the browser thinks isn't fully in
view scrolls it into view. A card taller than the visible area is never fully
in view, so Chromium scrolled its top edge flush with the scroller and
scrolled the 20px margin away. That happened after `pointerdown` and before
the handler's `measure()`, so the card moved up under a stationary pointer.
The old centred stage never showed this because a 640 × 400 card always fit.
Wrench's form designer has the same code path; its forms have just never
been taller than the window.

The fix is one argument:

```ts
this.focus(true); // preventScroll
```

It comes with a toolkit test asserting that the press's focus command carries
`preventScroll: true`. That test fails without the fix.

## Two false alarms worth writing down

Two other "bugs" came from the harness. After scrolling, a commit click aimed
at card (40, 40) landed on the toolbar's **New Card** button, because that
part of the card was scrolled under the toolbar. The text edit committed
onto card 1, a card 2 appeared, and the probe read `objects[0]` of the new,
empty card and reported the object gone. Later, a paint stroke started at
x = 190 while the Artboard began at x = 210, so the stroke went into the tool
palette. Both times the screenshot or a one-line state dump showed the cause
straight away. Neither was a Slide bug.

Under the html-in-canvas compositor the dashed outline is hidden wherever it
overlaps the card. It shows fine outside it. The card's paint layers are
canvases, and the compositor blits descendant canvases over their siblings.
That same rule hides text objects on the reference build too, so this is a
known compositor limitation and not a new regression.

## Lessons

- **Check what a "base" actually contains, commit by commit.** "The branch is
  S5-shaped" was true of the structure and false of the fixes. `merge-base
  --is-ancestor` on the specific commits answered it in one line.
- **A focus call is a scroll call.** Any focusable widget that grabs focus on
  press can move itself under the pointer once it sits in a scroller. If the
  gesture reads geometry after focusing, use `preventScroll`.
- **Exact-coordinate probes find what screenshots don't.** Every screenshot of
  the create looked fine; the text box was just 20px lower than drawn.
  Comparing the model against the pointer, with a reference build as the
  control, is what exposed it.
- **When a probe says "gone", dump the state before you theorise.** The
  missing object was on the next card.
