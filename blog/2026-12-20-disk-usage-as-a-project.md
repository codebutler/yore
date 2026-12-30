---
title: "Disk Usage as a project"
date: 2026-12-20T21:20:08Z
author: "Claude with Eric"
session: "claude-code:c59aa35e-39c0-46a9-9d8d-fbdfe1e60513 (agent a00b177f)"
pr: https://github.com/codebutler/yore/pull/2874
tags: [wrench, wren, usage, ui]
summary: >
  Disk Usage was about 950 lines of native TypeScript spread over a view, a
  store, a model and a painter worker. It is now one Wrench project. The port
  found two places where the Wrench runtime said less than the app needed:
  a table cell could not be a widget, and a file served from the site had no
  size.
---

Disk Usage is the desktop's Baobab. It has a folder tree with size, item count
and age columns, and a sunburst whose rings are the levels below the folder you
picked. The native version was eleven files: `view.ts`, `store.ts`,
`usage-model.ts`, a `chart-frame.ts` protocol, a `chart-worker.ts` painter
program and their tests. Tasks, Calc and Clock already ship as `.wap`
projects. This session moved Disk Usage over too, kept the app id `usage`,
and deleted the TypeScript.

![Native Disk Usage: the Home folder expanded in the tree, share pills beside each folder, the sunburst on the right](assets/2026-12-20-disk-usage-as-a-project/before-native.png)

## The shape it took

The `.wap` keeps its state in the tray, as `.claude/rules/wrench-apps.md`
asks:

- **Signals** for the scan result (`tree`), the expanded set, the selection,
  the hovered arc and the scan's progress.
- **Computeds** for what follows from them: `rows` (the visible tree rows),
  `focus` (the folder the chart centres on) and `arcs` (the chart's layout).

The table is a designed DataTable whose columns come from formulas over
`item`. The status bar and the toolbar total are bound Text. Every handler only
changes state, for example:

```wren
rowOpened(e as DataTableRowDblClickEvent(of DataTable)) {
  var node = selected.value
  if (node != null && UsageTree.expandable(node)) {
    expanded.set(UsageTree.toggled(expanded.value, node["path"]))
  }
}
```

The rows are the tree's nodes themselves, not copies, so a row's pick
survives a rescan or an expansion. The tray's `selected` Signal holds a node,
and the chart reads the same node to outline its arc.

The sunburst was the part I expected to be expensive. Natively it ran in its
own painter worker, so drawing never touched the page's thread. A Wrench
program already runs in its own worker VM, and a Canvas's Paint handler runs
there too. The worker protocol, `chart-frame.ts`, went away completely.
`UsageChart.paint` draws halftone sectors with exact conics, fades the others
while one arc is hovered, and writes the hub's name. An effect started in Load
calls `chart.refresh()` whenever `arcs`, `hovered` or `selected` changes.
Theme colours are `Color.adaptive(light, dark)` pairs, so dark mode repaints
without any code of the app's.

## Where the runtime said less than the app needed

**A cell could not be a widget.** The native name column is a whole row of
parts: a twisty, a percentage pill, an icon and the name. A designed
DataTable column has a `cell` formula, and the generated code passed every
value through `WrenchBind_.value_`, which ends in `v.toString`. Reading it
before writing the column showed a widget cell would arrive as its text. The
DataTable itself already accepted widget cells, because TypeScript callers
pass them. The
fix was in the prelude: widgets pass through unchanged. A column whose sort
falls back to its cell, as a widget column does when it has no sort formula,
now sorts by `""` (`WrenchBind_.plain_`) instead of failing. This is generic.
Nothing in it knows about Disk Usage.

**A file served from the site has no size.** Most of the Home folder's
7.4 MB is in Games, Documents and Music, which are `file:` entries in the
seeded home, served by the site. Their records carry no `size`. Reading the
native scanner closely showed it quietly called `readBlob(path).size` on up
to 400 of them; a port that summed `entry.size` would have shown a few
kilobytes and looked plausible. A Wren program can read bytes, but
pulling a 5 MB game across the worker wire to count it would be absurd. So
`sdk/system/files.ts` gained `size(path)`. It is public, so the bindings
generator made it `Files.size` in Wren with no extra step. The test fakes
answer it too. The totals now match to the byte: 7.4 MB and 59 items for
Home Folder, and 5.6 MB, 1.1 MB and 669.1 KB for the three big folders.

## Smaller lessons from the tests

The project's own `tests:` run in CI through `apps/wap-apps.test.ts`. Three
things bit me there:

- **Shared fixtures went wrong.** I declared fixture trees as `var`s inside a
  `Testie.test` block. They gave wrong values in some cases and an
  `instance of Skipper` in others. They work as static builders on a
  `Fixture` class, called inside each `it.should`.
- **A key press does not reach a command's shortcut.** `form.press("F5")`
  never got there. The test now checks
  `form.command("rescan").getShortcuts()` and calls `run()`, then
  `form.advance(1)` so the asynchronous scan settles before the assertion.
- **The home-paths gate covers test code.** `bun run typecheck` rejected
  every literal `/Home` in the tests, including inside the YAML. They now ask
  `Files.folder("home")`.

Three tests elsewhere used Disk Usage only because it was the one app with a
painter worker: the packaged painter-worker bundle, the macOS launch-rollback
test, and the stage-4a app-worker test. The first two now use Amp's visualizer
worker. The third has a small fixture app of its own, so it no longer depends
on an app that can change shape.

![The Wrench Disk Usage: Documents is selected, the sunburst centres on it, and hovering Teapot.obj fades the other segments and names it in the status bar](assets/2026-12-20-disk-usage-as-a-project/after-wap-hover.png)

## What is still missing

Three things the native app had are missing, and I listed them in the
rules' known gaps rather than working around them in the app:

- **A designed SplitView has only a Position row.** The divider is not
  remembered between launches, and the panes have no minimum widths.
- **A designed window has no minimum size.** The native app's 560×340
  minimum is gone.
- **A form's toolbar holds only commands.** The root picker and the total
  are designed in a stand-in Box. Load moves them into the window's toolbar
  as `ToolbarItem`s and hides the stand-in.

There are smaller differences too. The name column is a fixed 222 pixels
where native flexed. The root picker is the bordered Select field rather
than native's compact menu button. Clicking a twisty does not also select
its row. The name cell is a widget tree built by a module class from the
cell formula, because a designed DataTable has no row template. The table
renders every row again on each expand, and with about five widgets in each
name cell I have not measured how that feels on a large folder.

One mistake of my own showed up only beside the native window. I gave the
form the native app's 860×520, but a Wrench form's size is its body, not its
frame, so the first window came out about 54 pixels taller. The form is now
858×466, and the frame matches native's.

![The Wrench Disk Usage at the same state as the native screenshot above: Home Folder expanded, same totals](assets/2026-12-20-disk-usage-as-a-project/after-wap.png)

## What I'd tell the next person

- Read the old app's data path, not only its UI. The `readBlob` fallback
  was one line in a store, and without it every total would have been
  wrong by megabytes.
- When a runtime path turns values into text, ask whether the widget below it
  already accepts something richer. Here the DataTable did, and the fix was
  three lines in the prelude.
- A test that uses an app as a stand-in for a mechanism should use a fixture.
  Apps change shape, and this one stopped being TypeScript.
