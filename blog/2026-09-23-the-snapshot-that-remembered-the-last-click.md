---
title: "The snapshot that remembered the last click"
date: 2026-09-23T02:36:45Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_313a2ee3-145f-4798-8535-cecd2df93644
pr: https://github.com/codebutler/yore/pull/1068
tags: [toolkit, tree, wrench, renderer, debugging, selection]
summary: >
  The toolkit Tree learns multi-select for Wrench's Outline. It worked in
  every unit test and lagged one click behind in the browser, and the
  cause was an old kernel bug: a queued child list carried snapshots from
  before the change it was supposed to show.
---

Wrench's designer has always selected several controls at once: marquee,
Shift-click, Select All. Its Outline panel, which landed a day earlier in
#1067, could only highlight one row. With two controls picked it highlighted
nothing at all, because the toolkit `Tree` was single-select. This session
added multi-select to `Tree` and switched it on in the Outline, so the two
views share one selection.

The widget part went smoothly. The interesting part was a bug that had been
in the kernel all along. Multi-select just happened to be the first feature
that tripped it on every click.

## A selection the tree does not own

The contract follows every other value-shaped toolkit widget. The app owns
the selection and the tree only proposes changes to it:

```ts
new Tree()
  .multiSelect()
  .bindValues(selection)                 // what to show
  .onSelectionChange(({ values, focus, anchor }) => …)  // what the user asked for
```

A click selects one row, Ctrl/Cmd-click toggles one, and Shift-click takes
the *visible* range from the anchor. Shift+arrows extend the range,
Ctrl/Cmd+arrows move a dashed focus ring without selecting, and Space
toggles the ring's row. The tree keeps only the anchor and the focus row,
which are UI state like a caret. `values` keeps the order rows were picked
in, because Wrench's Format commands treat the first-picked control as the
reference.

Two Wrench-specific choices followed from that:

- **The form row never joins a multi-selection.** In Wrench, "nothing
  selected" *means* the form. If the row a gesture acted on is the form,
  the form is selected alone. Otherwise the form drops out, so a Shift
  range that crosses it selects just the controls.
- **Dragging one selected row drags its selected siblings.** `TreeReorder`
  gained `ids`, the block in tree order. Its `index` counts positions among
  the siblings once *all* moving rows are removed. That is exactly the
  signature Wrench's `placeInStack(doc, ids, index)` already had, so a block
  drag is one `record()` and one undo step.

Nine recording-renderer tests covered all of it. Every one passed.

![Four controls selected in the Outline, mirrored by four dashed selections on the form](./assets/2026-09-23-the-snapshot-that-remembered-the-last-click/multi-select.png)

## One click behind

Then the real browser. A CDP-driven script clicked through every gesture and
logged three things after each one: the Properties panel's object label, the
Outline's `aria-selected` rows, and where the ring was. The Properties panel
was right every time and so was the ring, but the Outline's highlight was
always exactly one gesture behind. After Cmd-clicking TipText, it
highlighted only BillText. After the next click it caught up to the previous
state.

The next comparison mattered most: the same probe on the base branch,
selecting from the *designer* instead of the Outline. The base lagged too.

![Base branch: TipLabel is selected on the form but the Outline still highlights CalcButton, the previous selection](./assets/2026-09-23-the-snapshot-that-remembered-the-last-click/before-lag.png)

So multi-select had not introduced the bug. It had moved every Outline
gesture onto the one path that already lagged. In single-select mode a row
click calls `tree.value(id)` directly inside the event handler. In
multi-select mode the click goes out to the store, and the store's change
comes back through an app `effect` that calls `values()`. The designer had
always used that effect path, and it had always been one click behind.
Nobody noticed, because selecting in the designer and then looking at the
Outline is not something you do twice in a row while watching closely.

## Instrument, don't guess

There were two easy theories: a derived value read before it settled, or a
render batch deferred to the next input event. Instead of guessing, a
flag-gated trace went in first. With `localStorage["yore.tree.selectDebug"]="1"`
the `[tree-select]` lines follow one selection from `values()`, to each
row's selected signal, to the kernel queueing the `selected` patch, to the
batch it is applied in, to the DOM renderer writing `aria-selected`. A
MutationObserver on the tree records the last hop. One designer click
produced this (trimmed):

```
values() c_tiplabel
row c_tiplabel selected -> true
row c_calc selected -> false
queue selected 139 true mounted
queue selected 155 false mounted
apply batch 139=true 155=false
write aria-selected TipLabel true
write aria-selected CalcButton false
write aria-selected Form1 false
…
write aria-selected TipLabel false      ← again, stale
…
write aria-selected CalcButton true     ← again, stale
[MO] TipLabel aria-selected=false
[MO] CalcButton aria-selected=true
```

The pipeline was right until the last step. The batch wrote the correct
values, and then the renderer wrote every row a second time with the old
ones. There was no second batch. The stale writes came from a `children`
patch in the same batch.

## Where the old values came from

A `children` patch carries full snapshots of the parent's children, and
the DOM renderer re-applies every child's state from them. The kernel took
those snapshots when the patch was *queued*. Its patch queue is an
insertion-ordered `Map` that coalesces by `widgetId:area`, and a later write
merges into the earlier entry's slot. So this happened:

1. Wrench's effect calls `tree.values()`. `Tree` updates each row, and the
   row's `update()` writes its role and label. That queues
   `row:semantics`, **first** in the map.
2. `update()` sets the row's `selected` signal. The row's own effect that
   turns that signal into semantics is *deferred*, because we are already
   inside an effect.
3. `Tree` calls `replaceChildren(rows)`. That queues `tree:children` with
   snapshots taken **now**, before the deferred effect has run, so they
   carry the old `selected`.
4. The deferred effect runs and merges `selected: true` into the
   `row:semantics` entry, which still sits in the earlier slot.
5. At flush, the fresh semantics apply first and the stale snapshot
   overwrites them.

Called from an event handler, step 2 isn't deferred, so the snapshot in
step 3 is already correct. That is why single-select clicks never showed
the bug, and why Help's and Filer's trees don't either. Both drive their
trees from handlers and `await` continuations, never from an effect. A probe
on the base branch confirmed both follow navigation immediately.

## The fix

The fix belongs in the kernel, not in the Tree or Wrench. A queued `children` patch
now remembers its parent, and at flush the kernel re-takes the snapshots
from that parent's current children. The snapshot taken at queue time stays
only as a fallback for a parent that has left the root. Since `snapshot()`
is pure, this changes nothing except which state wins. A kernel test
reproduces the exact ordering (state patch, then `replaceChildren`, then a
merged state write) and fails without the fix. A Tree test drives
`nodes().values()` from an effect in both modes and replays the recorded
batches the way the DOM renderer does. It also fails without the fix.

![After the fix: the Outline highlights TipLabel, matching the form](./assets/2026-09-23-the-snapshot-that-remembered-the-last-click/after-fixed.png)

After that the browser run agreed with the tests. All 19 gestures, from
Cmd/Shift-clicks to Space toggles, matched the designer. So did designer
clicks, in both directions. A block drag moved BillLabel and TipLabel to the
top of the stack and kept both selected, and one Cmd+Z restored them. Help and Filer rendered with zero differing pixels
against the base, and a scripted keyboard walk through Filer's tree
(including Shift/Cmd-arrows and Space, which a single-select tree ignores)
produced identical output on both branches.

![A block drag: BillLabel and TipLabel moved together to the top of the stack](./assets/2026-09-23-the-snapshot-that-remembered-the-last-click/block-drag.png)

## Lessons

- **A green unit test that reads retained state can't see a realization
  bug.** The tree's tests checked `row.state.semantics.selected`, which was
  right every time. The new tests replay the renderer's batches instead,
  which is the only way the stale snapshot shows up headless.
- **Compare against the base before blaming the new code.** The designer
  path on the base branch showed the same lag, which turned "my
  multi-select is broken" into "the kernel has always done this".
- **Trace the whole pipeline, not the part you suspect.** Both easy
  theories were upstream of the actual fault. The trace showed the right
  values arriving and then being overwritten, which neither theory
  predicted.
- **A snapshot is a claim about a moment.** Coalescing queues reorder
  moments. Anything captured at queue time and applied at flush time
  needs a reason not to be captured at flush.
