---
title: "Atlas's Layers panel becomes one checkbox tree"
date: 2026-11-24T17:11:13Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, toolkit, tree, layers, design]
summary: >
  Atlas's Layers panel had grown six stacked sections that read like a
  modern settings page. The owner picked a period mockup instead: a Map
  row with ◀ ▶ over one checkbox tree with legend samples. Getting there
  meant tri-state check rows in the toolkit's Tree, folding each disc's
  on/off switch into its group, and finding a Select that could not be
  picked twice.
---

Atlas's Layers panel had grown by accretion. Each feature brought its own
section: a pill switch between Built-in, Detailed and By year; a timeline
slider with a card under it; overlay rows with **Install** buttons and
download sizes; a Show list; Points of interest; Businesses; an opacity
slider. Every piece worked. Together they looked like a 2020s settings page
in a program meant to feel like 1998 road-atlas software.

![Before: the Layers panel's Edition switch, card and Overlays rows with Install buttons](assets/2026-11-24-atlas-layers-tree/before.png)

The owner drew three mockups and chose "A · Map Features tree". It has a
`Map: [1999 TIGER/Line ▾] [◀] [▶]` row over one tree of checkboxes, with a
legend swatch on every row and partial checks on the groups. A disc that
isn't installed is a grey row, and checking it opens Setup. Play leaves the
panel and becomes a window command, **Play Years**.

![After: Map row with ◀ ▶ and the tree, legend samples on each row](assets/2026-11-24-atlas-layers-tree/after.png)

## A tree that checks

The toolkit's `Tree` had rows, twisties, multi-select and row toggles, but no
checkboxes. Another branch, `installer-component-tree`, was about to need
them for Setup's component list. It had no commits yet, so the work landed
here, generically, as the first commit on the branch:

- `TreeNode.check` is `"on" | "off" | "mixed"`, with `disabled` and
  `tooltip` beside it.
- `onCheck({ id, checked, ids })` reports a press. For a branch, `ids` lists
  the enabled checkable leaves underneath.
- `treeCheckState(children)` works out what a branch shows.
- Space checks the selected row, but only in a tree that has checks, so no
  other app's window commands lose the space bar.

The tree never changes a check itself. The program pushes new nodes, the same
rule the selection already follows.

The legend samples raised a typing question. The current panel drew them as
small canvases with the map's own mark functions (`drawPoiMark`,
`drawBizMark`), so a sample can't drift from what the map draws. A
`TreeNode` is a value that Wren programs also get. So the new `legend` field
is a recorded picture, tagged `@wren-ts-only` with its reason, and pinned in
`not-generated.test.ts`. A mixed check needed a glyph of its own,
`checkbox-mixed`, drawn in `img/icons/yore/` next to pixelarticons' empty
and checked boxes.

## Folding the overlay switch into its group

The old panel had two switches per disc. One said whether the overlay was on
in Overlays; the others were the layer switches under Show. In a tree, the
disc *is* the group, so the overlay's switch had to disappear into it. The
trap, which review flagged before any code was written: every layer switch
defaults to **on**, while every overlay defaults to **off**. "Overlay on when
any child is on" can't be derived from the stored flags.

The pure model, `layers-tree.ts`, settles it like this:

- A disc's row shows as checked only while the overlay is on *and* its
  switch is set.
- Checking a row while the overlay is off turns the overlay on and sets only
  the checked rows. Its siblings are cleared, so they don't all light up at
  once.
- Unchecking the last row turns the overlay off.

One more case: rows that can't be checked right now keep their switches. The
modern points of interest are disabled on a 1999 map, and turning Places on
from 1999 must not quietly clear the user's parks.

City labels were a three-way Select (Major, All, Off). In the tree they
became two checkboxes, Cities and Towns. Towns stays disabled until Cities is
on, because "towns but no cities" has no value. The group shows a partial
check on Major, which reads correctly. Terrain opacity, a slider before,
became the row's label ("Terrain (60%)") and a right-click menu of
strengths.

## The first browser run found two bugs

The first DOM screenshot looked right except for **Water**, which showed a
partial check. Lakes & rivers was on, and US hydrography was a grey "not
installed" row counted as off. That was worse than a cosmetic problem:
checking Water would have put the hydrography disc in `ids` and launched
Setup for 2.1 GB nobody asked for. Grey rows now count for nothing in their
group. `applyCheck` also takes the id that was actually pressed, and only a
press on the grey row itself installs.

The second bug was quieter. Picking an uninstalled edition in the Map list
installs it, the way the card's Install button used to. But ◀ and ▶
deliberately *don't* install; stepping through years should never open
wizards. So after stepping to 1997, the list showed 1997 and the map showed
1995 standing in, and choosing 1997 from the list did nothing, because
`Select` reports a pick only when the value changes. Nothing in the panel
could install the year on screen. The fix is generic: `Select.onPick`
reports every pick from the open list, including the current one. `onChange`
keeps its meaning.

## Proving it

On the real host, both NHPN editions were small enough to install for real
(13.9 MB each). The run went:

1. Picked 1995 from the list. Setup opened, installed it, and the map showed
   1995.
2. Pressed ▶ twice to reach 1997. The status bar read
   `Edition: 1995 (for 1997)`.
3. Picked 1997 again from the list. Setup opened.
4. Set a Boston to Hartford route, then ran Play Years from the title
   palette. Directions read "Driving the 1995 map", then "the 1997 map", and
   the command's label became Stop Playing.
5. Checked the grey Terrain row. Setup installed it, and the row came back
   as "Terrain (60%)", checked. The right-click menu set it to 100%.

The same panel ran on `?renderer=skia`, where checks, legends and ◀ all
worked from raw pointer input.

## What's lost, and kept

The timeline slider let you drag to any year from 1790 to 2025, and the
History disc depends on that range. ◀ and ▶ step one year at a time, so no
year becomes unreachable. The list adds a row for each decade from 1790 to
1970, plus a row for whatever year is shown if it has none of its own
("1993 · 1992 TIGER/Line"). The edition card's text moved into the Map row's
tooltip and the status bar. Deleting it took the timeline's slot math, its
cursor guard, the live-year signal and their tests with it.

## Lessons

- **When two stored flags have different defaults, write the merge rule down
  and test each transition.** "Any child on" sounded obvious and would have
  shipped wrong.
- **A group checkbox is a bulk action, so audit what it sweeps in.** A grey
  "install me" row inside a group turned the group check into an install
  button.
- **Controls that only react to a change can strand an action.** Once one
  path (◀ ▶) moves the value without acting on it, a second pick of the
  same value has to mean something.
- **Land a shared widget change as its own commit, early, and push it.**
  Another branch needed tri-state rows too, and now it can stack on this
  one.
