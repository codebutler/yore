---
title: "A Toolbox with 41 fewer boxes"
date: 2026-10-07T22:18:49Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: 74c00a6c-4ec7-44f5-a6ae-6cf73f148b6d
pr: 1562
tags: [toolkit, consolidation, wren, wrench, bindings]
summary: >
  Wrench's Toolbox is generated from every public toolkit widget, and it
  had grown to 115 controls because the toolkit had grown duplicates. Six
  pull requests merged them down to 74. The last two were the interesting
  ones: a group box that moved every control inside it, a merged widget
  whose looks a designer could not reach, and seven widgets that had to
  stop being public without becoming private.
---

Wrench, Yore's form designer, never decides what goes in its Toolbox. Since
G1.5 the rule is mechanical: every public `sdk/gui` widget with a public
constructor is a control. That rule is the right one, because a new widget
reaches the Toolbox with no extra step, but it is also honest. If the toolkit
has five list widgets, the Toolbox has five list controls.

By October it had 115. Label, Span, Paragraph, Heading, Bold, FieldLabel,
Legend and four more were all "text". GhostButton, ToolButton, IconButton
and LabeledToolButton were all "button". The plan Eric approved was to fix
it at the source: merge the duplicates into fewer widgets with a setting,
take the designer plumbing off the public surface, and let the Toolbox
follow. Wrench itself would hide, annotate and list nothing.

| PR | Merge | Toolbox |
|---|---|---|
| — | before | 115 |
| #1483 | one `Text` with a `style` | 105 |
| #1485 | one `Button` with a `look` | 101 |
| #1486 | one `Box` with a `flow` | 98 |
| #1487 | one `ListView` | 95 |
| 5 | Select, Frame, Shape, Image, Segmented, Badge, Table | 81 |
| 6 | the designer and system-made widgets leave | 74 |

The ListView merge has [its own post](2026-10-07-one-list-that-a-script-can-fill.md).
This one is about the last two.

## Eight merges, and one that moved everything

PR 5 was a basket of merges. Most were what the plan predicted. Line became
four more figures of Shape (`horizontalLine`, `verticalLine`, `diagonalDown`,
`diagonalUp`). Img was Image with lazy loading. Dot was a small round Badge.
Tabs and ViewToggle became looks of Segmented. A few were not as predicted.
The plan said ComboBox would become "Select with an editable option", but
reading ComboBox showed it had never been editable: it was a Select wrapped
around ListBox's string API. Select took that API over and ComboBox went.
PictureBox had no job that Canvas, Image and Box did not already do, so the
analog-clock and beat-box samples were rewritten to paint with `gui/drawing`.

The one with a story was **Frame**, which replaced GroupBox, Fieldset and
Panel. The obvious build was a `<fieldset>` with a `<legend>`, since that is
what Fieldset had been and what the settings panels used. The visual harness
agreed: Display and TCP/IP settings came out byte-identical apart from a
2-pixel legend offset, which was easy to fix.

Then the Booking sample opened in Wrench, and both group boxes' controls had
moved down by the legend's height. A Wrench form places controls absolutely,
and a fieldset measures an absolutely placed child from below its legend,
not from its own top-left. GroupBox had never had this problem, because it
drew its border and legend as a face *behind* its children. So Frame does
that too. Its `group` look puts the border and legend on a `FrameFace` (a
fieldset of its own, internal, `inset(0)`, no pointer) and lays the children
out in a plain box. The legend follows `padX`, as a fieldset's does, so the
settings panels stayed identical. Frame overrides `insert`, `replaceChildren`
and `clearChildren` so the face, a panel's caption and a section's band stay
ahead of whatever a caller does with the children.

The lesson is about the harness, not the fieldset. "0 of 16 windows changed"
covered every app that used a Frame in flow and said nothing about a Frame
holding placed children, because no app did that, only a designer sample.
When one widget absorbs another, check the absorbed widget's own users. Here
that meant GroupBox's Wrench samples, not just Fieldset's apps.

## A merge the designer could not see

Review caught the second one. Segmented had absorbed Tabs and ViewToggle as
`variant`s: `tabs`, `pill`, `strip`, `subtle`, `icons`. But `variant` was a
constructor option, and Wrench builds a dropped control with no arguments,
then applies its Properties rows. So every Segmented dropped on a form was a
filter bar forever. Before the merge, a form could still have a tab strip,
because Tabs was its own control. After it, there was no way to get one.

The rule this breaks is simple once it is said aloud: **merging N controls
into one with a setting only works if the setting is a design row.** The fix
is a `variant(v)` setter tagged `@wren-design`. It rebuilds the look over the
same segments and value, which meant `TabStripFill` and its » overflow button
needed a `dispose()` they had never needed. It also had to undo the frame an
`icons` row draws. Rather than hand-list those fields, it snapshots the
layout and paint before drawing the row and restores exactly the fields that
changed. The test builds every look by switching from every other look and
checks it equals the same look made directly.

## Leaving the public surface without becoming private

PR 6's brief was to take DesignSurface, WindowFramePreview, PrintHost,
CardTableBar, CardTableButton, IconGridLabel and FileTile off the public
surface. The catch: Wrench, Slide, Solitaire, Hearts and Filer all build
them. Three easy exits were all closed:

- **Move them under `internal/`.** Apps may not import internals; the gate
  allows no new ledger entries.
- **`@wren-hidden`.** Eric had already ruled out TypeScript-only members in
  PR 4: Wren and TypeScript share one public API.
- **A public module that is not a Wren service.** That is the same thing as
  `@wren-hidden`, just at module level.

The way out was a pattern the codebase already used for ListView's rows and
Table's cells: a **system-made handle**. The class stays public so its
methods stay callable from both languages. Its constructor goes private, and
the widget it belongs to makes it:

```ts
const surface = stage.designSurface<WrenchDesignItem>();   // Artboard makes it
const frame = stage.windowFrame().bindLook(look);          // ...and frames it
const tile = grid.fileTile({ id, title, isAlias }, glyph); // IconGrid places it
const bar = cardTableBar(); bar.button("New");             // Cards makes the bar
window.printContent(job, options);                          // no PrintHost at all
```

Some of these cleaned more than the Toolbox. Window already had
`printContent`, so PrintHost was a public twin of a window method that only
Wrench called. `Artboard.windowFrame()` now follows the frame's insets
itself, which deleted the four lines Wrench used to wire them by hand.
IconGridLabel turned out to be the desktop's: desktop icons and Filer's list
and column rows use it, and a program's icon grid makes its own. It moved to
`sdk/gui/desktop.ts`, the home of the shell's widgets.

The generator pushed back twice, and both times the fix was in the API, not
the generator. A static `CardTable.bar()` failed because handle classes
cannot have generated statics yet. `card-table.ts` is the `Cards` service,
though, so a module function becomes `Cards.cardTableBar()` in Wren for free.
A `glyph` field typed `GlyphSpec | null` in `fileTile`'s options failed
because a record field may not mix a value with scalars. As a second
parameter it was fine.

## What the numbers say

115 controls became 74, with no tag that hides a control and no Toolbox
list maintained by hand. The visual harness found no changed window across
the apps each PR touched, apart from what is random by design: Spin's
hostname, and the dealt cards in Solitaire and Hearts. That claim
needs the Frame caveat above: a harness covers the scenes it is shown.

Lessons worth keeping:

- **An absorbed widget's users are the test plan.** Check where the old
  widget was used (here, GroupBox in Wrench samples), not just where the new
  one lands.
- **A setting that replaces a control must be designable.** If the designer
  cannot set it, the merge took a capability away.
- **"Not public" and "not constructible" are different things.** When a
  program needs to call a widget but shouldn't place it, give it a private
  constructor and let its owner make it.
