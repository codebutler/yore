---
title: "The one-pixel line under a tab"
date: 2026-09-24T16:30:17Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_b6de54d2-8ff6-4395-8e01-1f8fd9daa7c1
pr: https://github.com/codebutler/yore/pull/1122
tags: [toolkit, tabs, renderer, skia, wrench, accessibility]
summary: >
  Wrench's New Project dialog had tabs floating over a separate box. The
  toolkit's TabbedPane now draws the classic connected tab control by
  default: the strip is the frame's top edge, the selected tab shares the
  panel's colour and breaks the rule under it. The tab recipe had always
  tried to do this. A scroll container had been clipping the overlap the
  whole time.
---

Wrench's New Project dialog had four tabs, New / Examples / Existing /
Recent, above a bordered icon grid. The tabs sat in a tinted bar, the grid
sat in a box, and eight pixels of dialog ran between them. Nothing joined
the two, so the tabs read as a row of buttons rather than tabs of anything.
The review picked the classic fix: **connected tabs**. The strip sits on the
top edge of a framed panel, the selected tab opens into it, and the content
lives inside that one frame.

The fix had to be generic. The dialog is one of five places that use a
`TabbedPane` the same way, and patching one dialog would leave the other four
as they were.

![Wrench's New Project dialog before (left) and after (right). Before: a tinted tab bar, a gap, then a separately bordered grid. After: the tab strip sits on the frame, and the selected New tab opens into the panel.](assets/2026-09-24-connected-tabs/wrench-new-project-light.png)

## The recipe had always tried to do this

The first thing I read was the existing `tab` recipe in
`sdk/platform/renderer/widget-defaults.ts`. It already had the classic
trick: `margin-bottom: -1` on every tab, so a tab overlaps the strip's
bottom border by a pixel, and a selected-state `borderBottom` in the tab's
own background colour to cover the line. Someone had meant to build
connected tabs.

The strip recipe right above it undid that. It declared
`overflow-x: auto; overflow-y: hidden`, so the strip could scroll when there
were too many tabs. A scroll container clips its content at the padding box,
and the strip's bottom border lies outside the padding box. The one pixel of
overhang was clipped away every time, so the rule ran straight under the
selected tab. The selected tab also painted its bottom edge in its own tint
(accent at 16%), not the colour of whatever sat below, so nothing could have
joined even without the clip.

So connected tabs can't scroll. I considered two other ways around that and
dropped both. `overflow-x: clip` with `overflow-y: visible` does preserve the
overhang, but clipped tabs can't be scrolled to. Moving the rule into the
strip's background as a one-pixel gradient avoids the clip, but it adds a
second way to draw the same line, and the Skia renderer would have to copy
it. The rule I settled on: **connected tabs never scroll. They shrink**
(`shrink: 1`, `minWidth: 40`), **and their labels ellipsize.** Every tab stays
reachable, and the overlap is never clipped.

One detail was easy to miss. `text-overflow: ellipsis` doesn't apply to an
`inline-flex` container, and a tab is one, because it can carry a trailing
badge. So in the connected variant the label goes in its own `Span` with
`.ellipsis().minW(0)`. The subtle and strip variants keep their old
structure, so they render exactly as before. Dragging Help's rail down to
its 150px minimum shows the result: three tabs of 41 to 50px, each label cut
to an ellipsis, and the join still intact.

![Help's rail at its narrowest: the Contents, Index and Search tabs shrink and ellipsize, and the selected tab still opens into the frame.](assets/2026-09-24-connected-tabs/overflow-ellipsis.png)

## Paint order decides who owns the top border

A `TabbedPane` is two widgets the caller places: the strip, and `panes`,
the host its `.pane()` calls fill. `panes` is the later sibling, so it paints
over the strip. If the panel drew its own top border, that border would
cover the selected tab's overhang. So the top border belongs to the strip,
and the three recipes split the frame between them:

- `tabs-connected` is the strip. It has a one-pixel bottom rule, a
  transparent background, `align-items: flex-end`, and no overflow.
- `tab-connected` is a tab. Unselected, it has no bottom border and sits on
  the rule, tinted at 6%. Selected, it takes `{ token: "window" }` for both
  its background and its bottom edge, and `margin-bottom: -1`, so it hangs
  over the rule and paints it out.
- `tab-panel` is `TabbedPane.panes`. It draws left, right and bottom borders
  in the same colour as the rule, on the window colour.

![Zoomed in: the selected "New" tab has no line under it and opens into the panel; the unselected tabs sit two pixels lower, on the rule.](assets/2026-09-24-connected-tabs/join-zoom.png)

The "unselected tabs sit two pixels lower" part needed a small change to the
recipe system. Selection refinements in `WidgetRecipeDefaults` were
paint-only (`semanticSelected: PaintRefinementState`), and the lift is
geometry. I added `semanticSelectedLayout`, merged in `resolveWidgetStyle`
over the recipe's layout and under the widget's authored layout. The selected
tab gets 2px more top padding and the -1 margin. With the strip aligned to
the bottom, it ends up two pixels taller, one pixel lower, and its label
stays on the same baseline as its neighbours'. The DOM renderer emits the
same numbers into its `[aria-selected="true"]` rule.

Both renderers read that one table. The DOM renderer builds its recipe CSS
from the table, and the Skia renderer resolves every node through
`resolveWidgetStyle`. There is no desktop flag for the Skia path, so I added
a CanvasKit test, `skia-connected-tabs.test.ts`. It renders a pane in both
themes and checks the pixels on the rule row. Under the selected tab the
pixel equals the panel. Under the other tab it doesn't. The panel's side
border matches the rule's colour.

![CanvasKit renders the same connected tabs in light and dark.](assets/2026-09-24-connected-tabs/skia-light-dark.png)

## One Tab stop

The tabs were each a separate Tab stop, and only Enter and Space worked on
them. They now follow the WAI-ARIA tabs pattern. The strip is one Tab stop,
the selected tab. A roving `tabIndex` effect sets 0 on the selected tab and
-1 on the rest, the same way `ToolPalette` does it. Left and Right move to the
neighbouring tab and wrap, Home and End jump to the ends, and moving selects,
so the pane follows focus. `Tabs` and `TabbedPane` used to repeat the same
tab-building loop. That loop is now one function, `fillTabStrip`, so bare
`Tabs` strips (Internals, Chirp, Wire) got the arrow keys too. In the
browser, a real ArrowRight from "New" moved the selection and focus to
"Examples". The tab now had `tabindex=0`, the other three had `-1`, and the
page recorded no errors. The dotted focus ring fits inside the raised tab.

![After ArrowRight: Examples is selected, raised, joined to the frame, and carries the dotted focus ring.](assets/2026-09-24-connected-tabs/keyboard-focus.png)

## The frame doubles at the window edge

The first after-shots of YoreNet settings, the Executor hub and Help's rail
had a new problem. Each of those puts its tabs flush against a window edge.
The panel's left, right and bottom borders sat one pixel inside the window
frame, so each of those edges had two lines. The Wrench dialog didn't show
this because the dialog pads its content.

I did think about baking an inset into the recipe as margins. That would
double-inset the dialog, which is the one case that was already right. The
inset is a property of where the pair sits, not of the tabs. So the callers
set it: a gapless column with `.p(8)` around the strip and panes in YoreNet,
the Executor hub and TCP/IP, and `.p(6)` on Help's rail. The TabbedPane doc
comment and `gui-apps.md` now say so. They also cover the other trap: a
`gap` on the parent column opens a gap between strip and panel. The Wrench
dialog had exactly that (`gap(8)` on the body), so the pair moved into its
own column. Inside the frame, the grids and lists dropped their own borders,
because the frame is now the border.

![YoreNet settings before and after, in dark: the tabs join a frame inset from the window edge.](assets/2026-09-24-connected-tabs/yorenet-dark.png)

## Who gets which look

| Consumer | Look | Why |
|---|---|---|
| Wrench New Project | connected | a dialog property sheet |
| YoreNet settings | connected | a property sheet window |
| TCP/IP (settings-network) | connected | a property sheet; moved from a bare `Tabs` + four hand-bound panels to `TabbedPane` |
| Executor hub | connected | three tabbed pages in a hub window |
| Help's Contents/Index/Search | connected | the classic HTML Help navigation pane |
| Spin dev tabs, Internals sub-tabs ×3, Viewer sidebar, Scribe console | subtle (unchanged) | sub-strips inside a larger surface; a frame there would double-border |
| Internals, Chirp, Wire top tabs; Beacon compose | strip / subtle (unchanged) | app-level section navigation over a full-bleed body; no panel to join |

For the unchanged consumers I compared screenshots against a reference
worktree of the base commit, pixel for pixel. Internals (its top strip and its
subtle Bus sub-tabs), Viewer, Scribe, Wire and Chirp came out identical. Spin
differed only in the per-profile random hostname. Scribe's bottom tabs and
Spin's dev tabs are hidden until used, so the default shots didn't show them.
The unit tests cover their recipe instead.

![Wrench's Examples, Existing and Recent tabs, all inside one frame.](assets/2026-09-24-connected-tabs/wrench-new-project-tabs.png)

## Lessons

- **Read the recipe's intent before adding a new look.** The negative
  margin was already there. The bug was the scroll container around it, and
  once I knew that, I knew connected tabs must never scroll.
- **Paint order decides which widget owns a shared edge.** The later
  sibling covers the earlier one, so the rule belongs to the strip, and the
  panel draws three sides.
- **A selected state can change geometry, not only colour.** Letting the
  recipe table carry `semanticSelectedLayout` kept the lift in one place for
  both renderers, instead of an effect in the widget writing margins.
- **Check the frame at a window edge.** The dialog looked right because the
  dialog pads its content. The same widget in a window with no padding drew a
  doubled border.
