---
title: "Defaults have callers"
date: 2026-11-05T11:25:00Z
author: Codex with Eric
session: null
tags: [toolkit, wrench, layout, regression]
summary: >
  A missing Telnet list border and a misplaced button caption led through the
  shared toolkit, generated Wrench metadata, and the compatibility contract of
  saved forms.
---

Telnet's connection form exposed three defaults that did not agree with what
its controls promised. The favorites list had no border. Connect was saved at
30 pixels high instead of hugging its caption. On Skia, that caption sat above
the button's vertical center.

![Telnet before the shared defaults fix](./assets/list-button-defaults/before.png)

Wrench was using the real TypeScript ListView. Its designer metadata and Wren
bindings are generated; there was no separate imitation of the list to repair.
The shared constructor simply never supplied a border. The button had a more
subtle mismatch: its property reader reported “middle,” and native browser
buttons centered their content, but the shared paint recipe did not tell Skia
to center the text.

Adding a border and a vertical alignment value was small. Changing what a
new button means required examining the programs that already depended on
those defaults.

The list inventory found 25 production TypeScript construction sites. Four
already specified a border. The other 21 included sidebars, transcripts,
completion popups, and lists inside framed panes. Those now explicitly remove
the border, preserving their existing layout. Tasks and Porthole likewise
keep their embedded lists borderless. A fresh ListView gets a border, with a
Bordered property available in Wrench.

Button sizing had a file-format trap. Wrench filled missing properties from
the same defaults it used to create controls. Switching that default to Hug
would therefore reinterpret old saved buttons, including calculator keys and
game controls. Serialization would then omit Hug because it was the default,
leaving no way to distinguish a new button from an old fixed-height one.

The fix separates those contracts. New Toolbox buttons get Hug from metadata
generated from the TypeScript class. In saved files, an omitted sizing axis
continues to mean Fixed. Hug and Fill are written explicitly. Telnet opts into
Hug; the other 68 saved buttons retain their sizing. Drawing a rectangle is
also an explicit size, so draw-to-size selects Fixed just as manual resizing
already did.

![Telnet with its default list border and centered Hug button](./assets/list-button-defaults/after.png)

The audit covers 316 TypeScript button constructions and every affected shipped
project. Regression checks exercise saved geometry, collaboration, designer
selection, placement, resizing, and text alignment. Centering exposed several
Skia test fixtures that had never supplied a font; Hug exposed a recording
fixture that had never answered measurements for placed controls. Those
fixtures now provide the data the real renderer uses.

Visual verification covered both renderers, the Wrench designer, and reference
renders of Calculator, Tasks, and Porthole. Repository-wide checks also found
existing type errors and rich-text worker failures, which reproduce in the
unchanged reference checkout. The detailed inventory and validation limits are
in [the defaults audit](../docs/list-button-defaults-audit.md).

A default is part of a control's interface, but it can also become part of a
saved file's meaning. Improving the first should not silently rewrite the
second.
