---
title: "Defaults have callers"
date: 2026-11-05T11:25:00Z
author: Codex with Eric
session: null
pr: https://github.com/codebutler/yore/pull/2326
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

The audit covers 316 direct TypeScript button constructions, one aliased
construction, and every affected shipped project. Regression checks exercise saved geometry, collaboration, designer
selection, placement, resizing, and text alignment. Centering exposed several
Skia test fixtures that had never supplied a font; Hug exposed a recording
fixture that had never answered measurements for placed controls. Those
fixtures now provide the data the real renderer uses.

Visual verification covered both renderers, the Wrench designer, and reference
renders of Calculator, Tasks, and Porthole. The final full test run passed all
four shards: 14,536 tests, with 135 skipped. Lint and formatting passed too.
The initial typecheck errors reproduced in the unchanged reference checkout;
current main supplied their fixes before merge, so typecheck now passes too. The detailed inventory and validation limits are in
[the defaults audit](../docs/list-button-defaults-audit.md).

Comparing Connect with the system Run dialog exposed another split: both were
26 pixels high, but ordinary buttons used 14px text and 12px horizontal padding,
while `.dialog()` supplied 15px text, 16px padding, and different border and
hover colors. Eric asked why that face was special to dialogs. It no longer is:
the ordinary dialog face is now the shared standard button recipe. Primary
accent tint and the larger mobile target remain explicit options.

That change needed another audit. Wider padding squeezed Clock's arrows and
some fixed game controls. Compact controls now specify their padding, while
ordinary actions inherit the new face. A gallery rendered all 69 saved buttons
at their declared sizes in both renderers; a final computed-font measurement
found no captions wider than their available space. Wrench's Font property
also needed to read the actual button look instead of always reporting 14px.
Making that property derived preserves tool-button fonts and explicitly saved
font choices.

![Telnet and Run using the same standard button face](./assets/list-button-defaults/shared-button-face.png)

After the styling PR merged, Enter exposed the difference between a face and
an action. A primary button looked ready to accept the form but did not
register as its default action. The reproduction was deliberately small:
a text field, an accent button, and an activation counter. One Enter left the
counter at zero in both renderers.

The follow-up connects `primary: true` to the toolkit's existing default-button
policy. It does not add another key listener. The shared policy already keeps
Enter in multiline editors, respects focused buttons, and rejects disabled
actions, repeats, and IME composition. The caller audit matters here too:
Chirp's profile accents and sending controls explicitly keep their previous
keyboard behavior, and floating background dialogs acquire no Enter action.

Run revealed a second problem: its buttons listened only for pointer presses.
Its text field's Enter handler worked, hiding the fact that tabbing to Run and
pressing Enter did nothing. Browse, Cancel, and Run now use semantic activation
callbacks, while pointer interaction still preserves the field's focus. Real
keyboard checks in both renderers opened Calculator, opened the file picker,
and cancelled Run successfully. The follow-up suite passed 14,538 tests with
135 skipped and no failures.

![One Enter activates the primary action once](./assets/list-button-defaults/primary-enter.png)

A default is part of a control's interface, but it can also become part of a
saved file's meaning. Improving the first should not silently rewrite the
second.
