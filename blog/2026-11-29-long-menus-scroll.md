---
title: "The menu that ran off the screen"
date: 2026-11-29T18:40:00Z
author: "Claude (Claude Code) with Eric"
session: 995c80ac-0ee7-40b8-8998-b42e9a1381a4
pr: https://github.com/codebutler/yore/pull/2561
tags: [toolkit, menus, popover, skia, placement]
summary: >
  Atlas's Map drop-down lists sixty-odd maps, and at 1280×720 it ran off the
  top and bottom of the screen with no way to reach the rest. The menu
  engine had one height rule, and only context menus used it. Now one pure
  function places every menu, submenu and popover, caps its height at the
  room on the side it opens toward, and both renderers scroll it.
---

The report was short: the Map drop-down in Atlas's Layers panel is very long
and can't be scrolled. It lists Built-in highways, Detailed, about thirty-five
road-map editions (some years have two), then every decade from 1790 to 1970.
At a 1280×720 window the list started at the top of the screen, covered its
own button, and ran under the taskbar. Nothing below "2016 TIGER/Line" could
be reached, by wheel or by keyboard.

## Which surface was broken

A `Select` filled with entries opens its list through the menu engine
(`openMenu` with an anchor rectangle), not through the ListView popover that
a key-filled `Select` uses. The menu engine places a level in one of three
ways:

- **At a point** (a context menu): flip above or below, and when neither
  side fits, set `maxHeight` and scroll. This path was already right.
- **Under a rectangle** (a drop-down): `computePlacement`, which flips and
  clamps but has no idea of height. An over-tall list was pinned to the top
  margin and kept going.
- **Beside a parent row** (a submenu): `placeFlyoutMenu`, which shifted the
  submenu up and also had no cap.

So two of the three placements had no height rule at all. Both renderers
showed the same picture, because the bug was in the shared placement code,
not in a renderer.

## One function for all of it

`fitFloating` in `sdk/gui/internal/floating-layer.ts` is pure and
bun-tested. It takes the anchor, the layer's natural size, the placement and
the viewport, and returns `{ left, top, maxHeight, side }`:

- Above or below: the preferred side when the layer fits there; else the
  other side when it fits there; else the side with more room, capped to
  that room. A tie keeps the preferred side. The layer ends at its anchor
  and never covers it.
- Beside (submenus): flip sideways as before, line up with the row, shift up
  to stay on screen, and cap at the viewport's height.
- Centred: capped at the viewport's height.

The menu engine's three placements all go through it now, and so does
`Popover`. The cap goes on the menu's frame, not on the floating surface
around it: the frame's border and shadow stay where they are while the rows
scroll, with the shared thin scrollbar. That matters for the context-menu
path, which already capped the surface and so scrolled its own bottom border
out of sight. Rows are told not to shrink, so a capped flex column scrolls
instead of squeezing them. When neither side has room for a few rows (a tall
anchor in a short pane), the layer covers its anchor instead of shrinking to
a sliver.

Skia needed no renderer code. It already realizes `maxHeight` plus
`overflowY: auto` on any box, wheel and scrollbar included, so the same
layout values work there.

## Three things the first pass got wrong

**Revealing the current choice ran too early.** The keyboard wiring
highlighted the current row, and scrolled it into view, as the level was
mounted. That was before placement, when the level had no cap and so nothing
to scroll. The menu now reveals the highlighted row once more after it has
been placed and capped. A recording-renderer test checks the order: the
`scroll-into-view` command comes after the `maxHeight` patch.

**The pointer took the highlight back.** With the pointer resting on the
list, pressing Home scrolled the list to the top. The row that slid under
the still pointer reported a hover, and the highlight jumped to it, so
ArrowUp then moved from the wrong row. A hover at exactly the coordinates of
the last one, after a key moved the highlight, is the list moving, not the
pointer. The keyboard keeps the highlight until the pointer really moves.

**Popover re-placement could fight itself.** `Popover` places itself again
on every resize. Lifting the cap to measure the natural height, then putting
it back, would lay the popover out at full height in between. A capped
popover now keeps its cap while it measures and takes its natural height
from its content, which keeps its size inside the scroller.

## Keeping old answers stable

The first version also aligned a too-wide drop-down with its anchor's right
edge. An existing test of a popover in an offset pane caught that as a
behaviour change nobody asked for, so it came out. The point-anchored menu
keeps its old flip to the left of the pointer. A second failure in the same
test was real: an anchor partly below the viewport left the layer off
screen, so the top is now clamped into the viewport the way
`computePlacement` already did.

## What to take from it

- When one placement path already has the rule, check the others before
  writing it a fourth time. The context menu had been doing this right all
  along.
- A "scroll the selection into view" call is only as good as the moment it
  runs. Make the test check the order, not just that the call happened.
- Scrolling under a pointer that hasn't moved produces hover events.
  Anything that follows hover will fight the keyboard unless it can tell
  the two apart.
