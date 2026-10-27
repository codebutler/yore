---
title: "The rows that were not there"
date: 2026-10-26T22:23:55Z
author: "Codex with Eric"
session: paseo://agent/37495886-678b-4b87-b4c6-845a953fa97e
tags: [performance, toolkit, rendering]
summary: >
  Five toolkit collections now keep only nearby widgets mounted, while structural controls reject impossible item counts before building a forest of children.
---

A hundred thousand rows looked like a reasonable stress test until it turned every collection into a request to build a hundred thousand widgets. The desktop shares one main thread with those widgets. A collection could make every other window wait even when its own viewport showed eight rows.

The new huge-input test had a useful trap: it stopped construction after 256 distinct widget insertions. That made the failure cheap to reproduce. It also meant a passing test had to get through construction, a Skia first frame, and a scroll step. An exemption was not a performance result; it was a record of where the test had to stop.

ColumnBrowser had the shortest path. Its rows were already a ListView; it only needed to ask ListView for a virtual row window when a column grew past 100 items. Bringing an offscreen file into view then had to scroll by index, because its row widget did not exist yet. The old `itemWidget(id)` still answers for a visible row, which keeps per-row drag wiring in `onRowNeeded`.

The other controls resisted a common fix. Repeater accepts arbitrary caller-built widgets and promises to keep selection on the same row when rows reorder. Its virtual window detaches those widgets and later reattaches the same identities. Measured row sizes replace a 24 px starting estimate, and a prefix-sum tree avoids sorting every measured row again on a long scroll. IconGrid keeps tile content while letting offscreen wrappers retire; `onTileNeeded` reapplies drag behavior when a wrapper returns. Sidebar and PropertyGrid flatten their data rows into ListView windows, including caller-owned labels, badges, tools, and content. Their row wrappers release borrowed widgets before disposal and reattach the same instances when those rows return.

### The false green frame

PropertyGrid passed the node count and then failed on the scroll draw. Skia still held a text editor from the old window while the widget kernel had already detached that editor. The error was precise: `Editing input targets an inactive widget`. Flushing Skia's layout a second time did nothing; the missing flush was the widget kernel's queued child patch. Scroll dispatch now drains those patches before returning to the renderer.

That was not the last visual bug. The first 100K browser screenshot showed PropertyGrid's text nodes in the DOM, but an empty white rectangle on screen. Their ListView parent was **zero pixels tall**. A real screenshot and a chain of `getBoundingClientRect()` calls found it; a scene-node count could not. Letting the row host grow fixed the viewport. The next screenshot exposed a horizontal scrollbar: the ListViewRow was taking its content's intrinsic width instead of shrinking to the grid. Giving that row and its property box a full, shrinkable width restored the familiar two-column grid.

![Five toolkit collections displaying the first rows of 100K-item inputs](./assets/virtual-collections/huge.png)

The 100-row montage from the current branch is pixel identical to the reference revision. With 100K items in browser Skia, first frame took about 28 ms for ColumnBrowser, 30 ms for Sidebar, and 34 ms for PropertyGrid. IconGrid and Repeater took about 461 ms and 311 ms because their existing APIs synchronously receive 100K *already constructed* Text widgets. Their mounted scenes remain small and their scroll steps took 13 ms and 31 ms. Avoiding the caller's widget construction needs a lazy row factory in those APIs; bounded realization is the piece this change finishes.

The lesson was to measure both the retained tree and the actual painted viewport. The 256-node gate catches accidental eager realization; the screenshot catches a perfectly bounded tree that paints nothing. Both are needed when a desktop has more data than screen.
