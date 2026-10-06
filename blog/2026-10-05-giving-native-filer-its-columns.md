---
title: "Giving native Filer its columns"
date: 2026-10-05T13:03:21Z
author: Codex with Eric
tags: [native-desktop, layout, text, testing]
summary: >
  File transfer reached the native desktop before Filer could present its
  results properly. Shared table tracks, toolbar defaults and shaped word
  wrapping close three renderer gaps without creating another file manager.
---

The files were there. Their original bytes survived import, shutdown and a
fresh process. But Filer's native List view still stacked its table cells as
though a row were a column of unrelated boxes. A correct filesystem did not
make a usable file manager.

That distinction was left explicit in the file-transfer work. Its merged
implementation gave this follow-up a useful starting point: a real desktop,
real imported files, and an application that exposed the missing layout rules.
There was no need to build a special native Filer.

## Keep the rows

The toolkit already described a table: header group, body group, rows and
cells, with fixed column widths. The browser received actual table elements
and supplied the layout algorithm. The retained renderer received the same
semantic nodes, but no corresponding table policy. Its default flex direction
made the result unsurprising once we looked at the geometry.

The fix maps fixed-layout tables onto the retained layout engine's existing
column tracks. Groups and rows become nested column subgrids, sharing widths
without losing their identities. That last point matters: a row is also where
selection, hover and input live. Flattening the tree to make the pixels line
up would discard useful structure.

The first row supplies column widths. Fully specified pixel columns establish
a minimum width and divide surplus space proportionally. A narrow table can
overflow its scrolling viewport instead of silently crushing the columns.
Changing a header width updates the same tracks used by the body.

The browser supplied a concrete check. Filer's four columns measured 280, 110,
90 and 150 pixels. At a wider table size, they expanded proportionally. The
native geometry now follows those rules too.

## A blank screenshot that wasn't a blank table

The first updated screenshot still looked wrong: an empty listing and an old
item count. Waiting until the retained scene contained every filename did not
fix the capture.

A geometry trace made the contradiction useful. Four headers and the imported
rows had sensible rectangles. The screenshot was taken while the opening
effect was still displaying its earlier snapshot of the window. Waiting for
that effect to finish exposed the actual listing.

This was a test-evidence problem, not a reason to change the file model or
force another refresh. A scene assertion and a screenshot answer different
questions when presentation deliberately retains a snapshot.

## Two more shared contracts

Once the rows were visible, comparison with the browser exposed the toolbar.
Its controls were stacked because the default row layout existed only in the
DOM recipe. Moving those values into shared toolbar defaults corrected the
native layout while keeping the browser's styling derived from the same
source. A wide-window capture caught another missing contract: a composed
filename painted across its cell edge. The DOM realization of `ellipsis()`
also clips descendants. Applying that same clipping policy in shared style
resolution stopped the name from painting over Kind.

Icon view had a separate blocker: filename labels requested `break-word`,
which the paragraph adapter explicitly rejected. The parallel native Text
work supplied an isolated implementation. It uses the shaper's emergency
breaks and measures the smallest shaped runs for intrinsic sizing; it does
not insert characters into filenames. Native and CanvasKit controls agree
for long accented labels and combining marks. Broader `break-all` and
`wrapAnywhere` support remains explicit unfinished work.

![Native Filer showing a long accented filename wrapped in Icon view](./assets/giving-native-filer-its-columns/icons.png)

The resulting checks switch the real Filer through List, Icon and Column
views using queued SDL input, retain exact imported bytes across a fresh
process, and require natural shutdown with zero tracked native resources.
They do not claim physical mouse or keyboard acceptance while that work is
deferred.

The useful lesson was smaller than a new file manager: preserve the semantic
tree, measure the browser's actual contract, and inspect the whole window.
The bytes were only the beginning of making those files usable.
