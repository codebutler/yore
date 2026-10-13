---
title: "One Icon control, two ways to draw"
date: 2026-10-10T22:21:03Z
author: Codex (gpt-6-astra) with Eric
session: null
# This session ran in a local Paseo worktree; no public session URL was supplied.
tags: [toolkit, wrench, icons, migration]
summary: >
  Consolidating Icon and Glyph removed a duplicate Wrench control while keeping
  both text-coloured symbols and composed file pictures in the toolkit.
---

The Wrench Pictures toolbox offered both Icon and Glyph. They looked like close
relatives, yet they represented different paths through the toolkit. Icon was a
small named symbol that took its colour from text. Glyph could compose a file or
app picture with measured layers and badges. The distinction was useful in the
renderer and confusing in the designer: a person placing an icon had to choose
the implementation before choosing the appearance.

The fix had to start below Wrench. Its controls and property sheets come from
generated Wren bindings, so hiding one toolbox entry would have left two public
controls in the system. The direction was a migration: one public `Icon`, with
no `Glyph` compatibility alias.

## Move the capability, then remove the name

`Icon` now accepts either a name for a text-coloured symbol or a spec and
metrics for a composed picture. Its `look` property gives Wrench an explicit
Symbol or Picture choice, while the `iconName` property labels the visual name
separately from the form designer's `(Name)` identifier. That separation
matters: editing the picture should not rename the control in code.

The renderer still has internal glyph specs and state; those are drawing data,
not a second widget kind. DOM, Skia, and scene layout now interpret that state
on an `icon` widget. The public `Glyph` export, generated Wren class, generated
designer class, and toolbox entry are gone. Existing uses in the shell and apps
were migrated to `Icon`, along with fixtures, tests, and declarations. A small
AST migration script records the repeatable part of that change.

The subtle part was preserving both layouts. A symbol has the toolkit's compact
icon defaults; a file picture takes its box size from its metrics. Applying the
symbol defaults to every `icon` would have squeezed the richer picture into the
wrong geometry. The layout path now checks whether the icon carries picture
state before choosing its size.

## Check the generated surface

Wrench generated a single Icon toolbox item after the binding change. Placing
it exposed an Icon name field and a Look selector. Changing Look to Picture
kept the control identifier `icon1`, and a folder picture appeared on the form.

![Wrench showing the Icon control with Picture look and a folder name](./assets/one-icon-control/wrench-icon-picture.png)

The focused tests covered the two rendering modes, designer generation, and
form loading. Lint, formatting, type checking, and generated-binding checks
passed. The full local suite exposed one timing-sensitive worker import check
under parallel load; that check passed when run alone. That result is worth
recording because a slow shared test process can look like a migration failure
without one.

The useful boundary is now clearer: the toolkit offers one control for the
user's intent, and the renderer keeps the lower-level drawing data it needs.
When a designer is generated from public bindings, a true consolidation means
changing the public API and every consumer, then letting the designer follow.
