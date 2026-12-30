---
title: "A control on its own"
date: 2026-10-01T11:15:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1352
tags: [wrench, wren, toolkit, designer, g2]
summary: >
  G1 made every public toolkit widget a Wrench control. G2 asked what each
  one looks like when you drop it on a form with nothing set. The answer,
  measured across all 113 controls, was "often nothing at all". Four PRs
  later, containers hold others in named slots, record-driven widgets draw
  their own empty state, and a dropped control shows what it is.
---

G1 ended with a satisfying sentence: every public widget in the toolkit is a
Toolbox control in Wrench. There are 113 of them. G2 started with the
question that sentence skips over: drag one onto a form, set nothing, press
Run. What do you see?

The handoff listed five suspects: ToolPalette, PropertyGrid, DockLayout,
DesignSurface and DocumentTabs, "empty or odd when dropped". It also said the
list was unverified. So before writing any code, the session put every
control on a form, 20 to a page, at its designer size, and ran each page.

![Twenty controls dropped at their default size and run: most of the data
widgets draw nothing at all](assets/2026-10-01-a-control-on-its-own/dropped-before.png)

Five suspects turned into about twenty. DataTable, Tree, VirtualList, IconGrid
and CardTable didn't draw anything: no frame, no hint, just the form behind
them. Tabs and Segmented were empty strips. Bold, FieldLabel, InlineCode and
CodeBlock had no text, while their neighbours Label, Heading and Span showed
their names. A ToolButton at 24×22 read "But". A VectorCanvas drew a 640×480
checkerboard over a 320×240 box. The survey was cheap: a 30-line script that
calls the form model's `addControl` in a loop, plus six screenshots. It turned
a guess into the slice plan.

## Slots: a split view that holds the form's controls

The work downstream (container UserControls, the Sheet/Pixels/Vector/Slide
player phases) waited on one thing: a way for a control to hold others in
named places. A SplitView has two panes. A child dropped on the left pane has
to stay in the left pane when it runs, when it prints, and when the divider
moves.

The bindings plan had already named the tag, `@wren-slot`. Nothing consumed
it. The parser recorded it as free text, and the generator ignored it. The
grammar it ended up with names the parameter, then the slot:

```ts
/**
 * @wren-slot paneA a First pane
 * @wren-slot paneB b Second pane
 */
constructor(paneA: Widget = new Box(), paneB: Widget = new Box(), opts = {}) {
```

The generator records which constructor argument each slot is (or which
one-widget setter: Artboard's `surface(widget)`). Wrench builds the control
with a fresh `Box` in each slot and asks the instance for `slot("a")` when it
places a child. The form model got a `slot` field. A missing or unknown slot
is the container's first, so a file can't name a pane that doesn't exist.

The designer half was the interesting one. `DesignSurface` already drew
children inside their container's wrapper, measured the ones that flow, and
hit-tested a nested tree. A slot isn't an item, though. It's a box *inside a
container's content* that only the layout knows the size of. Rather than
teach every hit-test, drop target and insertion line about slots, each
registered slot becomes an internal frame item: unselectable, measured from
its widget, the parent of the children that sit in it. The existing geometry
code then works unchanged, and the change a drop reports is translated back
at the boundary:

```ts
if (change.type !== "resize" && typeof change.parent === "string") {
  const into = this.#frameOwner(change.parent);
  if (into) out = { ...change, parent: into.id, slot: into.slot };
}
```

The first browser run looked right in the designer and wrong at run time.
Dragging the divider moved the panes, but the list in the left pane stayed
150 pixels wide. Slot anchoring was new code, so it was the obvious suspect.
The session put temporary logging into the run view's reanchor path instead
of guessing. The log showed every slot reporting its size and every reanchor
firing, with anchors `{"top":true,"left":true}`. The sample said
`anchor: top bottom left right`. In this codebase an anchor pins one edge per
axis; stretching is a Fill sizing mode. The runtime was right and the sample
was wrong. The fix was `widthSizing: fill` in the sample, and the logging came
back out.

![Card File running: a Toolbar, a SplitView with the cards' list in one pane
and the open card in the other, and a StatusBar](assets/2026-10-01-a-control-on-its-own/card-file-running.png)

The second slip was smaller. Moving a 160-pixel PictureBox into a 150-pixel
pane landed it at x = 280: invisible, clipped past the pane's edge. The move
math kept its old offset when the item didn't fit the new frame. Now an item
too big for the container it lands in goes to the near edge.

Toolbar and StatusBar got the other half of the container story. They used
to be "place" containers, so their buttons sat at stored x/y like controls on
a form. Now they're `@wren-container flow row own`. The widget lays out its
own children, so Wrench never writes Row/Column spacing over the toolbar's
recipe. The designer attaches the buttons inside the real Toolbar widget,
where the same slot machinery measures them. Memo's buttons moved 2 pixels
right and 4 down, now centred in the bar, and their stored x/y no longer
mean anything.

## Empty states, and the cost of a child

The product question was already settled when the session started. A dropped
record-driven widget draws an honest empty state of its own, useful at run
time too. It doesn't get design-time sample data, which would be nostalgia
for VB6's placeholder grid.

The first version gave each widget an `EmptyState` child at construction,
hidden unless the widget was empty and had text. The browser shots were fine.
The test run wasn't: "TabbedPane hosts its panes; the strip keeps only its
tabs" failed, along with an IconGrid structure test and a DesignSurface child
count. The tests were right. A tablist that grows an extra child is a
tablist with an extra child, for the accessibility tree as much as for a
unit test. And the change would have reached about forty TypeScript
consumers that never asked for a note.

So the note became lazy. `EmptyNote` doesn't create anything until it's given
text, and a host that rebuilds its children (Tree, DataTable) puts back
`note.children`, which is empty until then. TypeScript callers keep exactly
the tree they had. A dropped control gets the text from its designer default
(`@wren-default "No rows"`), so Wrench shows it, and a program can set its
own with `empty("Nothing yet")`.

![The same page after: No rows, No items, No properties, No tabs, No
piles](assets/2026-10-01-a-control-on-its-own/dropped-after.png)

## "N ew"

The Card File sample's toolbar read "N ew". The session checked the
integration build before blaming anything: same gap, so it was pre-existing.
The cause was one level down. A caption with an access key is styled text,
two runs: an underlined "N" and "ew". The DOM renderer put each run straight
into its host. A ToolButton is a flex container with a gap, so each run
became a flex item with 4 pixels between them. A styled line with more than
one run is now wrapped in one span. That's harmless in a block host and right
in a flex one. Help, which renders hundreds of styled runs, diffed at 169
pixels out of a million, all of them the Trash icon.

## What's still open

TabbedPane isn't a slot container. Its strip and its pages are two separate
widgets, and its pages are keyed by tab value. Whether to reshape it is a
decision, not a fix. Tabs, TabbedPane, Segmented and Sidebar now take their
items as a list row, so a dropped one can at least be filled in. A few leaf
surfaces (Glyph, CameraSource, the PDF views) are still blank without
content, and VectorCanvas still draws its scene past a smaller box.

## Lessons

- **Survey before you plan.** A five-item suspect list was a quarter of the
  real one, and the survey cost less than the first PR's tests.
- **Reuse geometry by modelling the new thing as an old one.** A slot as an
  internal frame item got hit-testing, drop targets, insertion lines and
  measurement for free. A slot as a special case would have touched all four.
- **An "invisible" child still changes the tree.** If a default-off feature
  needs a node, don't create the node until the feature is on.
- **When the log contradicts the sample, believe the log.** The anchoring bug
  was in the data, and only a measured run could say so.
