---
title: "A Toolbox that fills its panel: list and icon views for ToolPalette"
date: 2026-09-23T12:00:44Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_a12016b7-d5e5-4498-aa21-3ad6ad01a628
pr: https://github.com/codebutler/yore/pull/1087
tags: [wrench, burst, toolkit, tool-palette, layout, keyboard]
summary: >
  Wrench's Toolbox and Burst's Tools panel now switch between an icon view
  that adds columns as the panel widens and a list view with each tool's
  name. The work went into the shared ToolPalette. The layout primitive was
  already there. The harder parts were keyboard navigation over a column
  count that depends on the width, and one glyph that turned up twice.
---

Wrench's Toolbox was a two-column grid of 32px buttons, fixed at 76px wide.
Drag its dock panel to 350px and you got the same two columns with a lot of
empty panel beside them. With twenty-two tools (twenty-one controls plus the
Pointer), you had to scroll a short slot to reach the bottom rows, even when the
panel had room to show them all. And an icon-only grid is hard to learn:
the `PictureBox` and `Image` glyphs don't say which is which.

The job was a toggle between two views: an icon grid whose column count
follows the panel's width, and a list that shows each tool's name.

**Before:** ![Wrench's Toolbox before the change: a fixed two-column grid in a wider panel](assets/toolbox-list-icon-views/wrench-before.png)

## The work belongs in the shared widget

Wrench's Toolbox is not its own widget. It is `ToolPalette`
(`sdk/gui/widgets/tool-palette.ts`), which Brush, Burst and Slide use as well.
So the change had to go in the shared widget, as an option only some palettes
use. Wrench and Burst host the palette in a `DockLayout` panel that can be
resized, floated and auto-hidden, so a responsive layout helps them. Brush and
Slide put it in a fixed rail at the window's left, and they had to stay
pixel-identical.

The shape that came out is one option:

```ts
new ToolPalette({ …, views: { persistKey: "wrench.toolbox" } })
```

Without `views`, the constructor runs the same chain as before: fixed width and
`gridCols(columns)`. With it, the palette drops its width, takes `minW(0)`, puts
a `ViewToggle` (the same list/icons segmented control Filer uses) at the top,
and stores the choice under `yore-tool-palette.<key>.view`.

## The layout primitive already existed

I expected to add an auto-fill grid to the toolkit. It was already there:
`Widget.gridAutoFill(columnWidth)` maps to `repeat(auto-fill, 32px)` in the DOM
renderer and to the matching Yoga logic in the Skia renderer, with
recording-renderer tests. The tiles keep their size and the browser works out
how many columns fit. That part took one line.

![Icon view at a wide panel: eight columns](assets/toolbox-list-icon-views/wrench-icons-wide.png)

## Keyboard navigation over a moving column count

`ToolPalette` is one tab stop. Arrow keys move focus in the WAI-ARIA toolbar
pattern, and Up/Down move by one row inside a group and cross into the next
group at the same column. That arithmetic used a fixed `#columns` number. Now
the number of columns depends on a width that only the renderer knows.

Measuring on each key press would have worked, but `measure()` is a synchronous
command, and the recording renderer returns nothing for it. Instead each group's
grid listens for its own `resize` events and turns the width into a count:

```ts
fitted.set(Math.max(1, Math.floor((width + GAP) / (CELL + GAP))));
```

`#columns` became a signal: 1 in list view, `fitted` in icon view, and the
constant for a fixed palette. The existing neighbour code runs unchanged. With
one column, "one row down" means "the next item", so list view's Up/Down worked
without any new code. A hidden group reports width 0, which is ignored.

The unknown was re-parenting. `DockLayout` moves a panel's live content into a
slide-out or a floating tool window without rebuilding it. If the moved grid
didn't get a new resize event, the arrow keys would keep the old count. In the
browser it did: the auto-hide slide-out reflowed to five columns, the float to
five and then two when narrowed, and re-docking restored the original count.

![The Toolbox auto-hidden and slid out: the re-parented grid reflows to its new width](assets/toolbox-list-icon-views/wrench-autohide-slideout.png)

## One widget per tool, restyled

List view could have been a second set of widgets, one `ListRow` per tool,
shown in turn with the grid. I kept one widget per tool instead, and an effect
restyles it when the view changes: the 32×32 bevel becomes a 24px flat row with
the name shown. Focus, the roving tab stop and the pressed state all belong to
that one widget, so they survive a switch. The row follows `ListRow`'s shape
(a leading icon, a hover wash, a selected wash) at toolbox density rather than
`ListRow`'s 6px vertical padding, which would have made twenty-two tools about
750px tall.

![List view: one row per tool with its name; a Button drawn from it](assets/toolbox-list-icon-views/wrench-list-draw.png)

## The glyph that showed up twice

When Burst first rendered, its palette showed the `grid-2x2` glyph twice: once
for the new Icon view button and once for Burst's own **Snap to pixel grid**
toggle. `ToolPalette`'s own rule says glyphs must not repeat anywhere in one
palette. The Icon view button keeps `grid-2x2`, because that's what it means in
Filer and the file picker. Burst's Snap moved to `wrench-align-grid` (a box on a
dot grid), which describes snapping better anyway. The `views` option's doc
comment now names the two glyphs it reserves.

![Burst's Tools panel floated and narrowed to two columns, with the new Snap glyph](assets/toolbox-list-icon-views/burst-float-narrow.png)

## Checking what didn't change

Brush and Slide don't opt in, so their palettes should render exactly as
before. I rendered both on this branch and on the base revision in two fresh
agent-browser sessions at the same viewport, then compared the window regions:
0 differing pixels for each. I also looked at both screenshots to make sure
they showed the real palettes and not an empty desktop.

## Lessons

- **Look for the primitive before building one.** `gridAutoFill` already had
  both renderers and tests.
- **Turn a layout fact into a signal once.** Once `#columns` was a signal fed
  by resize events, the keyboard code didn't need to know about views at all.
- **Keep one widget when only the look changes.** Restyling kept focus and
  selection with no extra code; two widget sets would have needed syncing.
- **Adding a control to a shared widget can clash with a consumer.** The Snap
  glyph collision only showed up in Burst's render.

## Gaps

Wrench doesn't set up a float host on this base, so its Toolbox can auto-hide
but can't float. I tested floating in Burst. A single column is reachable only
below the panels' minimum widths (100px in Wrench, 88px in Burst), so the
one-column case is covered by the unit test rather than the browser run.
