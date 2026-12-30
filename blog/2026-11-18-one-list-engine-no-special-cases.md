---
title: "The runtime that knew too many names"
date: 2026-11-18T05:30:00Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/yore/pull/2432
tags: [wrench, wren, toolkit, lists, bindings, refactor, debugging]
summary: >
  A Telnet double-click bug became a question: why do Wrench apps use
  Repeater for lists when ListView exists? Answering it rebuilt ListView,
  Select and Repeater as one list engine and removed every widget- and
  tray-kind special case from the Wren runtime, replacing them with
  declarations on the widgets themselves.
---

It started with a list in Telnet that would not open anything on a
double-click. The fix (#2415) was small. The press event named the list,
not the row, because the list subscribed to presses itself, so the code
that looked up "which row was pressed?" never found one. The tests had
passed because they emitted the press with a row's id, which is a shape no
renderer ever sends.

The follow-up question was the interesting one. Telnet's Favorites was a
`Repeater`, not a `ListView`, and the Wrench rules said that was correct:
"a list of rows is a Repeater; not a ListView filled by hand". The reason
was historical. In Wrench only the Repeater could bind its rows to data. A
ListView could be filled with strings, by code. So the rule steered people
away from the obvious widget.

The direction that came back was to make ListView the right answer: build
it on top of Repeater, make both usable in Wrench through generated code
only, and have the runtime handle no specific widget at all.

## How many names the runtime knew

Two audits came back before any code changed. The list one was expected:
Repeater's row template was handled by a `REPEATER_TYPE = "Repeater"`
check, threaded through the form compiler, the designer metadata and a
150-line hand-written Wren bridge, `WrenchRepeat_`. A ListView subclass of
Repeater would have silently got none of it, because the check matched a
name, not a class.

The runtime-wide audit was the bigger surprise. Radio grouping was decided
by `spec.type === "Radio"`. Seven controls had placement fix-ups in an
`instanceof` chain. The dashed design outline for an empty Box or Image was
two more branches. The Toolbox order was a hand-kept list of seventeen
names. The paint preview required `c.type === "Canvas"` and a hard-coded
wire string. DataTable had its own field on every saved control, its own
model file and its own bridge, `WrenchTable_`. Timers had their own unload
list and import special case. The tray kinds (Signal, Computed, Store,
Share) were a hand-written table, with `kind === "Store"` branches across
the IDE. Thirteen groups in all.

The plan that came out of it had two parts. Part A was the list engine:
Repeater keeps rows and the pick by key, the bindings generator gives any
class with that API `items(source)` and `selectedItem` by its *shape*,
ListView becomes a subclass, and Wrench gets lists without code. Part B
replaced each special case with a declaration on the widget, a `@wren-*`
JSDoc tag the generator reads. The tray kinds, written in Wren and unable
to carry JSDoc, use Wren attributes (`#tray`, `#trayRow`, `#trayDispose`).
The last task added a typecheck gate,
`scripts/check-wren-runtime-widget-names.mjs`, that fails if any of the 75
generated control and tray-kind names is used to decide or look something
up in the runtime, generator, bindings or Wrench.

## The decisions that changed during the run

Three requests arrived mid-execution, and each made the result simpler.

The first was about the two ways a ListView could be filled: Items, and an
old options face of strings (`options`, `addOption`, `sorted`). Nothing in
TypeScript used the options face; about fifteen Wren samples did, mostly
by rebuilding the list from code. It was deleted. A static list is now an
Items formula holding a list literal. Select, the drop-down, had the same
face, and it went too. Select now fills exactly like a ListView, including
row templates.

The second was whether Items could be bound to a Store in the designer
with no code. It could, but only by typing a formula. The binding picker
listed every property of every object, never offered the Store itself,
defaulted to `items` even for true/false rows, and could not reach a field
of the picked record. Those became a task. The picker now offers sources
typed to the row, drills down through cells and record fields, and has a
visible bind button on every Properties row, because a right-click menu is
not where someone who doesn't write formulas will look.

The third was to bring the tray kinds under the same rule.

![The Wrench designer with a no-code form: a Select and a ListView bound to one Store, the Select's open list after typing K, and the designer's ghost rows behind](assets/one-list-engine-no-special-cases/no-code-select.png)

## The bugs the reviews found

Every task went through a separate reviewer, and most needed a fix round.
A few of the findings are worth keeping.

**`selectedItem` ignored the user.** The new Wren `selectedItem` cached the
picked item in a cell that only `pick_` and the change listener wrote, and
the listener was only installed when something *assigned* `selectedItem`
first. A program that just read it after a click got `null`. A later round
found the mirror bug: a pick made in code (`list.selectedIndex = 1`)
reached the host but never the VM cell. This mattered more than it looked.
The Chat Room sample's test started failing, and its "fix" was going to be
to click the row in the test instead. That would have hidden that a linked
Selected cell, the no-code binding, didn't follow code picks at all. The
real fix routes code picks through the same VM path as user picks, using a
new generic `after` option in the bindings that runs Wren statements after
a fluent host call.

**A saved file silently lost its table.** DataTable's columns moved from a
per-type `table:` field to a generic `specs.columns`. With no migration (by
design), an old file's `table:` was ignored on load, the control got the
default one-column table, and the next save erased the user's columns. The
reviewer reproduced it with a scratch parse. The fix was generic: the
reader now refuses any control field it does not know, naming it. All 61
shipped projects still load.

**The anchoring that depended on the window's opening size.** This one was
from #2415, but it is the same lesson. A Fill control in a container slot
was anchored against the slot's *first* size, so the Favorites list was 21
pixels taller than its panel at one window size and left a gap at another.

## The regressions the narrow test runs missed

The implementers ran the tests their brief named. Twice that was not
enough. A `selectedIndex` past the end of the list stopped being refused
with a warning when ListView lost its own setter. Chat Room's "ignore a
second Connect" test broke when Select was rewritten. Both were found only
because a later task happened to run the whole `sdk/wren/runtime`
directory, and both were bisected to their commit. After that, every
dispatch ran the full runtime directory, plus a check against `main` for
any failure.

The final browser pass found the subtler ones, against a reference render
from `main` on both renderers:

- **Tasks scrolled twice as far.** At 5,000 rows, scrolling landed on row
  238 where main showed 123: an empty row was measured before Wren filled
  it, so every row's estimate was wrong.
- **Adding a task took 55 ms against main's 21 ms.** A profile put 142 ms
  of the run in `YoreError`. Decoding `rowKeys(List(of String or Num))`
  tried `String` first for each of 5,000 numeric keys and threw 5,000
  validation errors per update. A non-throwing check, plus sending only the
  keys that changed (`spliceRowKeys`), brought it to 26 ms.
- **The hover was lighter than main.** Main stacked two hover washes, the
  row's and the template box's, and the new ListView had only one. The fix
  was to match main exactly, not to argue that one wash was cleaner.
- **Keys typed into a freshly opened code tab were lost.** This one turned
  out to be on main too, 5 times in 10 cold tries; the branch only made it
  slightly more likely. A character key that arrived while the editor's
  input queue was waiting was claimed and never typed. It is fixed now, at
  16 of 16, with a `yore.codeEditor.inputDebug` trace left in the tree.

One flaky timeout in the design-preview tests looked like a boot-time
regression until it was measured: three runs each at base and head, base
failing once and head never. That is not a regression, but it had to be
measured to say so.

## The follow-ups

Three items were left open when #2432 merged. Each came out differently.

**The gate's blind spot was bigger than the two names in the note.** The
gate caught widget *names*, not one widget's *members* read by name:
`repeater.props.direction === "row"` and `binds?.rowsSelectable` passed it.
The gate now also flags any designer row key the base `Widget` class does
not have, read off a control (`x.props.K`, `props["K"]`) or compared with a
row key. Its first run found 13 hits, not 2. The rest were Box's
`flow`, `gridColumns` and `gridRowSizes` in the layout code, and two
`iconName` and `gridRowSizes` checks in Wrench's Properties code.
Each became a declaration on the widget: `@wren-template across=direction:row
picks=rowsSelectable`, `@wren-container flow=flow columns=gridColumns
rowSizes=gridRowSizes`, and `@wren-design format=icon|tracks`. A first draft
of the comparison rule flagged every `=== "value"` in the generator (a
hundred hits), because "value" is a member of some widget too. It now looks
only at comparisons with a row `key`.

**Porthole's Desktops list became a ListView,** with its pick in a tray
cell bound to Selected. The rendering is pixel-identical to main on both
renderers.

**The Tasks timing gap did not reproduce.** The plan was an incremental
row-key update. A trace and a CPU profile of one add came first, and they
showed the branch doing no more main-thread or worker work than the
pre-merge main. The dialog's close animation dominated both. Twenty adds
each at 5,000 tasks, timed from the click to the status text changing,
gave 46.6 ms on the pre-merge main and 47.0 ms on the branch: three frames
either way. The earlier 26 against 21 ms did not show up on the path a
user waits on, so no code changed for it.

## What to keep

- **A name check is a capability a subclass silently loses.** Declare
  what a class can do on the class, and let the runtime read the
  declaration. Then the gate is cheap: derive the names from the
  generated catalog and fail on any branch-shaped use. A name held in a
  constant, the first bypass anyone reaches for, has to be in it too.
- **Test events in the shape the renderer sends them.** A press with a
  row's id tested a path that never runs.
- **When a test needs changing to pass, ask what it was protecting.** The
  Chat Room test was right. The code had lost a behaviour.
- **Run the whole directory, not the files the task names.** Two
  regressions slipped past per-task runs and were caught a task later by
  accident.
- **Compare against main, pixel for pixel, on both renderers.** The
  doubled scroll, the hover wash and the 1px Skia scroll difference were
  all invisible in tests and obvious in a diff.
- **Measure a gap on the path the user waits on before fixing it.** The
  Tasks timing gap did not reproduce there; the fix planned for it would
  have optimized work that was already the same as main's.
