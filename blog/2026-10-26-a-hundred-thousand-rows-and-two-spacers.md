---
title: "A hundred thousand rows and two spacers"
date: 2026-10-26T22:32:48Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/a00341c2-c9af-4aa7-9de0-66cf3a48f9ca
pr: https://github.com/codebutler/yore/pull/2009
tags: [performance, toolkit, virtualization, datatable, tree, table]
summary: >
  DataTable, Tree and Table built every row before their first frame, so a big
  folder or log froze the desktop. Now they realize the rows near the view
  between two spacers — and the Table taught us that a builder API can only
  be windowed where the caller tells you a batch has ended.
---

On `main` this morning, handing a `DataTable` ten thousand rows froze the
browser tab long enough that the automation driving it gave up. Not "slow":
the page never answered again in the five minutes we waited. A `Table` of the
same size took 21.7 seconds of main-thread time before it drew anything, and a
`Tree` 1.5 seconds. At a hundred thousand rows — the size the new huge-input
gate (#1972) feeds every collection widget — none of them got as far as a
first frame.

The desktop is one page. One app's long list is everyone's frozen cursor,
which is exactly what epic #1975 is about. Issue #1994 listed thirteen
widgets that build more than 1,024 child nodes before their first frame; this
session took the first three.

## The precedent was already in the tree

`ListView` has windowed itself for a long time: past `AUTO_VIRTUAL_ROWS`
(400) it keeps a spacer the height of every row and only the frames near the
viewport, each absolutely positioned. That trick does not transfer to a
table. A `DataTable` body is a CSS-grid row group whose rows are column
*subgrids*; pull a row out of flow with `position: absolute` and it stops
sharing the column tracks with the header. So the table version is plainer:
the body holds a spacer row, the rows near the view, and a spacer row, all in
flow, and only the two spacers have explicit heights.

The shared arithmetic went into one small headless module,
`sdk/gui/internal/row-window.ts`: a uniform-height window, a prefix-sum window
for rows of different heights, and `revealTop`, which scrolls the least to
show a row under an optional sticky header. All three widgets use it, all
three switch on at the same 400-row threshold, and below it nothing changes —
the 100-row control renders the same node counts before and after (208, 601
and 202).

## DataTable: the keys must stop reading widgets

The rendering half was a day's worth of care, not cleverness. The harder part
was everything that quietly assumed every row existed:

- `#rowWidgets[index]` was indexed by the *model* index in `#reveal`,
  `#pageSize` and `#paintCursor`. With a window that array is offset by
  `range.start`; read it unadjusted and the cursor ring lands on the wrong
  row with no error at all.
- Reveal used to scroll the row above into view first, then the row itself,
  so a row never hid under the sticky header. A row that does not exist
  cannot be scrolled into view. With one row height, reveal is arithmetic:
  `revealTop(scrollTop, viewport, head + index × rowHeight, rowHeight, head)`.
- `#selectedRows()` and `#cursorIndex()` called `model.rows()`, which made
  TanStack materialize visible cells for *every* row on each keypress. They
  now read the originals; the model grew `rowsIn(start, end)` so only
  realized rows make cells.
- Cell widgets the app hands in (Filer's name cells) used to be disposed only
  when their row left the *data*. A row leaving the *window* must give the
  widget back first, or scrolling past it destroys app state.

The last one surfaced only at the very end, in a consumer: Filer kept its
own `Map` of row widgets for drag feedback, filled from `onRowBuilt`. Once a
selected row scrolls out it is disposed, and setting opacity on a disposed
widget throws — so a drag in a big folder would have died at its first frame.
Filer now asks `grid.rowWidget(path)`, which knows what exists.

Row height starts as a 24px estimate and adopts the first realized row's
measured height on the next turn; rows are one ellipsized line, so one number
holds.

## Tree: separate the list from the widgets

`Tree` had one array, `#visibleRows: TreeRow[]`, doing two jobs: it was the
order the keys walk, ranges extend over and reveal searches, *and* it was the
widgets in the tree. Windowing meant splitting it: `#flat` is the shown rows
as values (node, depth, open) with an id → index map, and `#realized` is the
handful of `TreeRow`s that exist. Every keyboard path, Shift-range and
`#keepSelectionVisible` moved to the flat list; drop targets stayed on the
realized rows, because the pointer is always over the view.

One trap: Help's contents tree is not its own scroller — it grows to its rows
and its pane scrolls. A windowed reveal that only computes the tree's own
scroll top would silently do nothing there. So after the arithmetic, the
realized row still calls `scrollIntoView`, which is a no-op when the tree
already scrolled and the real reveal when an ancestor has to.

## Table: you cannot window what you are handed one row at a time

`Table` is a builder. A program says `table.body().row().cell("Ada")`, and
each call returns a live widget the caller may keep styling. The gate counts
every `WidgetNode.insert` from the start of construction — attached or not —
so "attach the first 400 and then stop" fails before it starts: four hundred
rows and their cells are already in the count by the time anything could
decide to window.

The seam that works is the one the toolkit already had for bulk rebuilds,
`withTableUpdates`. Inside a batch, `body().row()` makes the row but does not
insert it, and `cell()` on a held row queues the cell instead of inserting it.
When the batch ends the table decides: if it scrolls itself and has more than
400 rows, it realizes the window (measured heights, prefix sums, two spacer
rows the grid's column logic is told to ignore); otherwise every held row
joins the body exactly as it would have before. One self-inflicted bug here:
`row.child(widget)` on a held row computed its insertion index *before* the
queued cells were flushed in front of it, so the widget landed first. The fix
offsets the index by the cells that were waiting.

An unbatched table, or one that does not scroll itself, is unchanged. That is
deliberate: those rows are the caller's widgets in the caller's tree, and
nothing tells the table when the caller is done.

## The numbers

Apple M1 Pro, 10 cores, dpr 1, headless Chromium via agent-browser (ANGLE
Metal); the window is 360×320. "Worst gap" is the longest frame-to-frame gap
during construction and first paint.

| Widget | Renderer | Before, 10K rows | After, 100K rows |
|---|---|---|---|
| DataTable | DOM | tab unresponsive > 5 min (100K: > 10 min) | 52 nodes, worst gap 283 ms |
| DataTable | Skia | 20,008 nodes, 13.9 s gap | 52 nodes, 317 ms |
| Tree | DOM | 60,001 nodes, 1.58 s gap | 135 nodes, 33 ms |
| Tree | Skia | 60,001 nodes, 6.35 s gap | 135 nodes, 50 ms |
| Table | DOM | 20,002 nodes, 21.7 s gap | 64 nodes, 917 ms |
| Table | Skia | 20,002 nodes, 14.9 s gap | 64 nodes, 917 ms |

![A DataTable window titled "DATATABLE 100000" scrolled to the middle: the sticky Name header above rows 47826 to 47837, the only rows that exist](./assets/a-hundred-thousand-rows-and-two-spacers/datatable-row-47826.png)

The 100-row controls are identical before and after (208, 601 and 202
nodes, no long tasks on DOM).
The scroll step after the first frame stays within two frames for all three.
What is left in the "after" column is not realization. DataTable's ~300 ms
is TanStack's core row model building 100K row objects (and sorting does the
same again); Table's ~900 ms is the caller constructing 200,000 row and cell
widgets — the builder API's own price. Both are named in the PR as the next
seam rather than explained away.

## What I would tell the next person

- **An array that is both the model and the widgets is the real obstacle.**
  The windowing math is fifteen lines; finding every reader of
  `#visibleRows` and `#rowWidgets` is the work.
- **Measure the "before" with a smaller N when the big one never returns.**
  "Did not finish" is a result, but 10K numbers show how it scales.
- **Count what the gate counts.** The Table design fell out of reading how
  the watchdog records insertions, not out of how windowing usually works.
- **A builder API can only be bounded where the caller marks an end.** Batches
  are that mark; without one, the honest answer is to leave the widget eager.
