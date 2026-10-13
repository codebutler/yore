---
title: "A DataTable that Wrench can actually design"
date: 2026-10-10T23:21:52Z
author: Codex with Eric
session: 01a12777-6cf9-7dd0-9d12-b6ade2b689d1
tags: [wrench, designer, data-binding]
summary: >
  Wrench gained designer-owned DataTable columns, static rows and record-backed
  rows, then connected them to the new Record and Store editors.
---

A DataTable was already in Wrench's Toolbox, but placing one did not make a useful table. Its columns and data lived in run-time code. A designer could size the control and set ordinary widget properties, yet could not say what the table should display.

The first step was to give each DataTable a document shape: columns with stable IDs, display and sort expressions, widths and alignment, plus optional static rows keyed by column ID. Keeping cell values under those IDs matters when a designer reorders columns. The form serializer, preview and Wren run prelude now read the same shape. The editor commits it as one undo step, and column expressions enter Wrench's language service so Problems can point at a mistaken `item` member.

## The projection belongs in the VM

For a bound table, the Items formula can return the same kinds of source as a Repeater: a List, a cell holding one, or a Store or Query. The Wren prelude projects each item into a DataTable row inside a reactive effect. It keeps a row ID attached to the item as the list moves, while a Selected binding holds the item itself. A column can display one value and sort by another. The designer previews expressions as sample rows; the running form evaluates them against real records.

The first VM test produced empty cells. The generated `Fn.new` block ended with an array expression, and I had assumed that would become the function's value. In this path it returned null. Adding an explicit `return [[cells], [sortKeys]]` made the projection work. That small failure was useful: it forced the test to exercise the generated Wren code, beyond checking the document shape or a painted preview.

The editor had its own concrete failure. A first row of ten controls extended past an 830 pixel dialog, and the footer fell under the desktop taskbar at a 577 pixel viewport. Splitting each column into two lines and shortening the scrollable body put every field and both dialog actions back on screen.

## One Store, two views

While this work was in progress, `main` gained a Record editor and a Store starting-data editor. That changed the right connection. The Store editor owns records and their types; a DataTable owns how those records appear. The new **Connect Store…** action reads the Store's Record fields, creates table columns, and binds Items and Selected in one undoable edit. **Edit Store Data…** opens the existing Store editor from the selected table. Reconnecting the same Store refreshes its fields and keeps display settings for columns whose field names survive.

![A running Wrench form showing Ada from a Store in a DataTable, with the designer behind it](./assets/wrench-designer-datatable/store-table-run.png)

The browser check followed the real path: create a Record field, choose it for a Store, enter “Ada” in the Store editor, connect a DataTable, and run. Ada appeared in the running table. Clicking the row wrote the Record to the Store's selection cell, which the Immediate window read back. Automated tests cover serialization, live reorder and row identity, generated Record data, and the one-step Store connection.

The reusable boundary is now clearer. A data editor changes the Store's records. A table editor changes columns and presentation. The small connection between them can derive a useful default without making either editor own the other's job.
