---
title: "The outline that could not be clicked"
date: 2026-09-23T02:07:42Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_1d44846c-b786-4e3c-9c99-a0c70056a6bd
pr: https://github.com/codebutler/yore/pull/1067
tags: [wrench, toolkit, tree, designer, keyboard]
summary: >
  Wrench gets an Outline panel: the form and its controls as a tree, with
  two-way selection, inline rename, drag-to-restack and per-row lock and eye
  toggles. The toolkit Tree could do almost none of that, and four bugs that
  hid in it and around it only showed up once a real mouse and keyboard
  drove it.
---

Wrench's designer needed a Document Outline — the panel IDE form designers
use to find the control buried under three others. The brief was plain: a
tree of the form and its controls, selection that follows the designer both
ways, rename with F2 or a double-click, drag a row to restack, and a lock and
an eye on every row.

![The Outline under the Toolbox: TotalLabel dragged to the bottom of the
stack, BillLabel hidden with its eye, TipText renamed to
TipPercent](assets/the-outline-that-could-not-be-clicked/outline.png)

## The widget was most of the work

The toolkit already had a `Tree`, with keyboard navigation added a week
earlier. It had no rename, no per-row buttons, and its drag-and-drop only
drops *into* a branch, which is Filer's operation. In a flat outline every
drop landed on the form row and said nothing about position.

So the Tree grew four additive things, each a closed value in and a value
event out: `onRename` (F2, double-click or `beginRename(id)`, reported as a
request so a refused name costs nothing to undo), `TreeNode.toggles` with
`onRowToggle`, `muted` rows, and `sortable()` / `onReorder({ id, parent,
index })`, which draws an insertion line and computes the index among the
siblings with the dragged row taken out. That index is exactly what the
model's new `placeInStack(doc, ids, index)` wants — `bringToFront` and
`sendToBack` are now one-line calls into it.

![Dragging TotalLabel above CalcButton: an accent line marks the landing
between the two rows](assets/the-outline-that-could-not-be-clicked/drag.png)

The order is the stack, bottom first and topmost last. It is the model's
array order, so a row's position *is* its z-order and no mapping can drift.

## Four bugs a unit test would not find

Every one of these passed `bun test` and failed in the browser.

**The highlight froze after the first click.** The Outline drives
`tree.nodes(...).value(...)` from an effect. The first time that effect ran,
the Tree built its rows inside it, so each row's `selected` binding belonged
to the app's effect. The next time it ran, Solid disposed the previous run's
children, and with them every highlight binding. Rows now build under their
own root. The regression test builds the rows *inside* an effect; the first
version of that test built them before, and passed with the fix taken out.

**Clicking a row did not focus the tree.** The row's press is consumed, so
the browser never moves focus. The next arrow key went to the window
instead, nudged the selected control ten pixels, and autosave wrote the
move to the file. A row click now focuses the tree, which is `SelectList`'s
existing rule.

**F2 opened the Run dialog.** The desktop's F2 launcher sat in the keyboard
broker's default tier, which runs *before* focused widgets. It belongs in
the global tier, after them. The integration branch had made the same fix
for the Properties grid's F2 in parallel, so the merge kept its copy.

**The eye selected the row instead of hiding the control.** In a sortable
tree every row is a drag source, and a drag source takes pointer capture on
pointer-down. Capture retargets the click, so the icon never saw it. The
toggles and the twisty now opt out with `noDrag()`. The twisty had the same
latent bug in every `dnd()` tree.

## Hidden, but still there

The eye hides a control in the designer only. That turned out to need
something the surface lacked. `DesignSurface` drops unselectable items from
the selection each time its items change, and Wrench publishes new items
after every edit. A hidden control picked in the Outline to change a
property would lose its selection on the first keystroke. `DesignItem` now
has `hidden`: the item is not drawn, hit, swept by the marquee, given
handles or moved by a gesture, but it stays in the selection another view
gave it.

## Lessons

- **Drive it with the real input path.** All four bugs were in event routing
  (ownership, focus, key tiers, pointer capture). The recording renderer
  cannot see any of them.
- **Check that a regression test fails without the fix.** One of them did
  not.
- **When a widget can't do the job, extend the widget.** The Outline itself
  is about a hundred lines of view code; the Tree and `DesignSurface`
  changes are what the next outline, layers panel or scene graph will
  reuse.

A side note on the harness: after `agent-browser press Control+z`, every
later key event in the page arrived with Control still down, and the
browser session reset soon after. Chords went through raw CDP key events
from then on.
