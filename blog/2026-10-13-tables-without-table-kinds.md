---
title: "The browser had been doing the table work"
date: 2026-10-13T17:32:19Z
author: Codex with Eric
session: codex://threads/01a13621-990e-7581-8d5a-9d8db05d1331
tags: [renderer, toolkit, skia, layout]
summary: >
  Moving tables and titled frames out of HTML-specific widget kinds exposed
  hidden sizing and paint behavior. The grid conversion works, but strict
  DOM pixel comparisons keep this slice in draft.
---

A table can have a perfectly respectable retained widget tree and still owe
its entire appearance to the browser. That was the problem behind renderer
boundary findings C3 and C4. The DOM renderer made HTML table elements and
fieldsets. Skia received the same widget names, but those names did not tell
it how to arrange ordinary tables or where to leave a gap around a frame's
title.

The audit needed one correction before work started: toolkit consolidation
had already replaced `GroupBox` with `Frame`. The browser dependency survived
inside its private face and a `legend` text style. Renaming the public control
had not removed the renderer boundary problem.

## Move the decisions before the boundary

The table composition now derives grid tracks, with row groups and rows using
column subgrids. Cells use ordinary column spans. Fixed layout remains a
public toolkit sizing choice, but the renderer receives no `tableLayout`,
`borderCollapse`, or special table kinds. The Skia-only fixed-table adapter
is gone.

This immediately improved the Network settings LAN panel. Its lease headers
had been stacked vertically in Skia. A shared grid gives IP, MAC, and Hostname
their actual columns, and its empty message spans them.

![Skia LAN settings with aligned lease columns and notched titled frames](./assets/tables-without-table-kinds/skia-lan.png)

Automatic sizing took more work. A browser table does not distribute spare
width like an ordinary grid's `auto` tracks. For a full-width table without
explicit column preferences, the toolkit first measures intrinsic tracks,
then expresses their proportions as ordinary tracks. Those measurements use
renderer-neutral receipts. Cell resize notifications matter: changing one
column can leave the overall table and row dimensions unchanged.

There was also a patch-ordering mistake in the first implementation. Deriving
a grid before queuing the children change produced updates for DOM nodes that
did not exist yet. Moving the notification after the children patch restored
the retained tree's ordering guarantee. DataTable rebuilds now batch their
derivation so a refresh does not repeatedly recompute a half-built table.

## Borders were layout too

Deleting collapsed-border CSS did not merely remove a line. Shared seams
contribute half their width to the cells on either side, and an outer seam
contributes half its width to the table's inset. Ignoring that changed column
widths, text positions, and row heights.

The toolkit now resolves adjacent border preferences into cell insets and
independent edge strokes. Both painters consume the same stroke rectangles.
A titled frame is simpler: its paint value identifies an ordinary title child,
and both renderers leave that child's bounds open in the top edge. The title
still participates in normal text measurement; the paint does not need an
HTML legend.

The general Network panels reached a zero-pixel DOM difference from main.
The table comparisons were less forgiving. The Markdown fixture retained eight
different seam-intersection pixels; LAN retained two. Internals and Filer had
much larger changed-pixel counts, largely small color differences in striped
rows and gradients, plus border differences. Matching column geometry did
not make their pixels identical.

I tried different DOM stroke projections while tracing those differences.
SVG crisp-edge rounding and background-image dithering were both relevant;
ordinary positioned paint rectangles were closer. That investigation is not
a reason to loosen the comparison. Exact DOM parity remains unfinished, so
this is a draft rather than a completed claim for C3/C4.

## A passing Markdown test was not enough

The real Skia Markdown test had supplied its own font stacks. Text preview in
the browser did not: both current main and this branch crashed on the missing
`prose` stack, or `workbench` when the document contained a heading. That blocks
the requested real-app Skia Markdown comparison independently of table layout.
The targeted renderer test now asserts header/body column alignment, rather
than accepting any nonzero table rectangle, but it does not erase that host
registration problem.

This slice also rebased cleanly over the control-recipe work in #1553. Its
shared renderer edits stay concentrated around the new paint values. Targeted
tests cover spans, mutations, minimum widths, shared insets, frame geometry,
and actual Skia grid layout; the full test suite was deliberately not run.

The lesson is concrete: inspect what the browser contributed before replacing
an element with a value. Keep sizing policy in the toolkit, keep paint geometry
shared, and keep the screenshot verdict separate from the typecheck verdict.
A table that has become a grid can still be several pixels away from finished.
