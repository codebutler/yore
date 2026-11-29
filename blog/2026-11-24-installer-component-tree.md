---
title: "Thirty-one street maps and one Setup wizard"
date: 2026-11-24T17:05:56Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: 2476
tags: [installer, packages, atlas, toolkit, tree, nsis]
summary: >
  Atlas now offers a road map for almost every year from 1980 to 2025, each
  on its own disc, and the Setup wizard could only show one disc at a time.
  The Choose Components page became a period NSIS component tree: groups
  that fold, partly checked group boxes, a description box and a Space
  required line. Getting there took a checkbox row in the toolkit's Tree, a
  few manifest fields, and one rule about which discs open the whole tree.
---

Atlas has grown into a shelf of discs. It has one disc per road-map year
(1980, 1992, 1995 and so on up to 2025), plus terrain, hydrography,
history, places and businesses. Each disc is a separate package. When you
asked for 1999, the Setup wizard showed you exactly one row, "Atlas USA
1999", and a Next button.

![Before: the 1999 disc asks for itself alone, as one row in an empty box](assets/installer-component-tree/before.png)

The approved mockup was an NSIS Choose Components page, the one every
1999 installer had: a tree of components with checkboxes, a grey "(required)"
row at the top, folders that fold, a description box under the tree, and
"Space required" in the corner. The mockup grouped the years by decade; the
one revision before building was to flatten that into a single folder of
years, one row each.

## The constraint that shaped everything

The installer must not know about Atlas, and it must not know about years.
Everything had to come from data the app declares. So the manifest's
`packages` entries gained three optional fields: `label` (the row's text,
"1999" instead of the registry's "Atlas USA 1999"), `group` (the folder)
and `description` (the box). The tree is built from manifest order: a group
sits where its first member sits, and an ungrouped package stays at the top
level.

Atlas derives all of it from its edition catalog. A short function turns
an edition's own facts into the description, such as
`1995 · National Highway Planning Network: highways only. Directions.` or
`1980 · GBF/DIME: streets of 323 metropolitan areas, city cores only.
Address search. No directions.` Built from the catalog's facts, the 1980
city maps cannot be described as "every street" by accident.

## The toolkit had a Tree, but not a checkbox Tree

The rule in this codebase is to never hand-roll a tree. `Tree` already had
`toggles`, the small eye and lock buttons on a layer row, but toggles are
icons at the end of a row, and they can't be partly checked. So `TreeNode`
gained `check: "on" | "off" | "mixed"`, `checkDisabled`, and a trailing
`detail` for the size. A press on the box, or Space on the selected row,
reports `onCheck(id, on)` as a *request*. The tree never changes the box
itself; the program sends it new nodes. That keeps the partly-checked rule
in the app's model, where it can be tested headless.

The box is drawn as a glyph: pixelarticons' `checkbox` and `checkbox-on`,
plus a new `checkbox-mixed` in `img/icons/yore/`. There is no
indeterminate state in the toolkit's `Checkbox`, and adding one would have
meant teaching both renderers a new native control state. A glyph paints the
same in the DOM and in Skia with no renderer work at all. One more detail:
the tree claims Space only while some row has a box. Otherwise every other
Tree in the desktop would start swallowing the window's Space commands.

## The bug the browser caught

The pure model (`apps/installer/components.ts`) had tests for groups,
partial checks, locked rows and the space sum. They passed. Then in the
browser I checked the "Street maps" box, which checked every year, and
clicked it again to clear them. Nothing happened.

The 1980 disc isn't published yet, so its row is greyed and can never be
checked. With it counted, the group could never read fully "on"; it stayed
"mixed" forever, and a click on a mixed box asks for *on*. The group was
stuck. The fix was one line: a member with nothing to install does not
count toward the group's state. The unit test had passed because its
fixture asserted the stuck behaviour as correct ("the group stays partly
checked"). It now asserts the opposite.

## Which wizard opens for a disc?

Atlas never forces a disc on launch. Every disc arrives through
`ensureDisc(id)`, from a Layers Install button or from Add/Remove Programs.
For the tree to appear wherever the wizard opens for Atlas, `ensureDisc`
had to open the owner's whole tree, with the requested disc preselected,
whenever it needs to fetch. A current disc still mounts instantly.

That rule had a casualty. Omnia declares two discs, its reference and an
optional Images disc, and loads each with its own `ensureDisc`. Applying
the rule everywhere would have added an Images row to Omnia's install, a
change nobody had asked for. So the tree opens only when the owner **groups** its packages. Grouping is an
explicit, generic declaration ("these discs belong in one component tree"),
not a check for a particular app. Omnia, which declares no groups, keeps its
one-row page, now drawn as a one-row tree.

Installing Detailed map from Add/Remove Programs now opens Atlas's whole
tree with that disc checked. Here Street maps is folded and Businesses,
which nothing is published for yet, is greyed:

![After: Atlas (required), Street maps folded, Extras partly checked with Detailed map ticked, Businesses greyed as not published, and 1.5 MB required](assets/installer-component-tree/after.png)

The same page under `?renderer=skia`, asked for 1999, with 1992 ticked by a
raw mouse press:

![After, Skia renderer: the same tree drawn by CanvasKit](assets/installer-component-tree/after-skia.png)

## Smaller decisions

- **"Atlas (required)"** is not a package. Atlas has no required disc. An
  app tree lists the app itself first, greyed and checked, and makes up no
  size for it.
- **Installed rows** start checked and greyed. Unchecking one would suggest
  it gets uninstalled, and removing a disc is Add/Remove Programs' job.
  **Space required** counts only the checked rows that will download.
- A tree opened for one disc mounts only that disc, not every installed
  edition it happens to list.
- The window grew from 480×320 to 560×460 to fit the page, so the Welcome
  and Finish pages grew with it.
- One bug showed only in an end-to-end install: each disc's progress page
  renamed the window after itself, so a tree install finished on "Completed
  the Atlas Data Setup". The page that chose the components now keeps the
  title.

## Lessons

- **Make the toolkit report requests, not state changes.** With `onCheck`
  as a request, the tri-state rule lives in a pure function, and the same
  Tree serves any program that needs checkboxes.
- **A fixture can encode the bug.** The stuck group passed because the test
  expected "mixed". Click through the real thing before trusting a test.
- **Opt-in by declaration beats detection.** "Owners that group their
  packages get the tree" is a rule any app can use, and it leaves apps that
  declare no groups exactly as they were.
