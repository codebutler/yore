---
title: "Box was the wrong parent"
date: 2026-10-26T00:13:16Z
author: "Claude (via Paseo) with Eric"
session: paseo://agent/9e1a5401-095e-41ed-8af4-e1e40c80dbf7
pr: https://github.com/codebutler/yore/pull/1947
tags: [wrench, toolkit, designer, wren-bindings, refactor]
summary: >
  Porthole's Panels button vanished from its status bar in the Wrench designer.
  The one-line fix was the third patch for the same bug. The real cause was
  forty-eight composite widgets inheriting a generic container's layout API, which
  Wrench dutifully replayed. Now only Box has it, and tests make sure it stays
  that way.
---

Open the Porthole project in Wrench and look at the bottom of the form. The
status bar is there, tinted and ruled. It is also empty. The running app has
status text and a Panels button at the right end. The designer shows neither.

![Porthole's form in the Wrench designer: the status bar along the bottom is empty](assets/box-was-the-wrong-parent/before.png)

## Where the button went

The DOM said the button existed and was laid out. It was at `y=605`. The
status bar ran from `y=560` to `586`, clipped. The button had been placed 45
pixels below the bar that held it, under the status text and the spacer. The
bar was stacking its children like a column.

`StatusBar` is declared `@wren-container flow row own`, which means it lays
out its own children in a row. Its paint recipe says so too
(`mode: "row"` in `STATUS_BAR_DEFAULTS`). But `StatusBar extends Box`, and
`Box` has a public `flow()` whose default is `"free"`:

```ts
flow(value: BoxFlow): this {
  this.#flow = value;
  switch (value) {
    case "row": return this.flexRow();
    // …
    default: return this.block();
  }
}
```

Wrench fills every Properties row's default into a control's stored props,
and the designer pushes those props back into the widget on every change.
`flow: "free"` came back around, `block()` overrode the recipe's row, and the
bar turned into a stack. `Toolbar` never hit this because it overrides
`flow()` to always return a row.

The first fix copied that: pin `StatusBar`'s flow to a row and add
`omit=flow,gridColumns` to its `@wren-control` tag. It worked, and the PR went
up with before and after screenshots.

## The third time

Review called it a recurring problem and sent the work back toward the
type hierarchy: these widgets should not have the rows in the first place.
The tests agreed. Next to the toolbar's test was
one called "split controls keep their pane layout when designer defaults are
replayed". `SplitView` and `ListDetail` already carried
`omit=flow,gridColumns`. `MediaControls` did too. Each one had been found and
patched by itself.

So I counted. Forty-eight classes extended `Box`: `Select`, `Notice`, `DataTable`,
`Tree`, `Spacer`, `PropertyGrid`, `DockLayout`, and more. The generated
designer metadata gave about 28 of them Box's `flow`, `gridColumns` and
`bordered` rows. And `bordered(false)`, the default, calls `noBorder()`.
That removes whatever border a widget's recipe drew. Any of them could break
the same way.

What did `Box` give these widgets? Nothing. Its constructor is
`super("box", recipe)`. Its only methods are `flow`, `gridColumns` and
`bordered`, the three things they must not have. `child()` and the rest live
on `Widget`. So the fix is to change the parent: each composite now extends
`Widget` and calls `super("box", recipe)`, the same call `Box` made. The
kernel sees the same widget. The generator has nothing to inherit, so the
rows are gone from TypeScript, from Wren, and from Wrench's Properties window.
`Toolbar` and `StatusBar` call `flexRow()` once in their constructors, and
the `omit=` patches and `flow()` overrides were deleted.

A script did most of the swap. The type checker found the rest: a handful
of variables and parameters typed `Box` that really meant "some widget"
(`TabStripFill`'s strip, the menu engine's rows, Omnia's main pane), plus
`RemoteDesktopViewer.widget()`. Porthole's form had `flow: column` and
`items: stretch` stored on its `DockLayout` and `DocumentLayout`. They only
did anything because of the leaked rows, and Wrench keeps no back-compat, so
they were deleted.

## The test that found a fourth

The gate has three parts. No designer control except `Box` has those rows.
No generated class is a `Box`. And a broader one: build every control,
replay all its defaults the way the designer does, and check its layout is
unchanged.

The third test failed on the first run, and not on a Box:

```
Expected: "Text {"overflowX":"hidden","overflowY":"hidden"}"
Received: "Text {"overflowX":"hidden","overflowY":"hidden","verticalAlignment":"top"}"
```

That is the other half of the bug. The control's first build already
skipped any row the widget reports at the same value, because setting a
native button's alignment to "middle" explicitly changes its layout. The
designer's live-edit path skipped that check and replayed everything. Moving
the check into the designer's `set` fixed Text. One edge case: Visible is a
value the designer keeps itself (a control always shows in the designer), so
it is never skipped.

That also explained a change in the new screenshot. The designer draws a
dashed outline around a control that would otherwise be invisible, such as
an empty Spacer or empty status text, so you can find and grab it. Those
outlines had been missing. A fresh box has no border at all, but
`bordered(false)` leaves a zero-width, transparent border value, and the
outline check reads any border value as "this control draws something". With the replay
gone, they show up.

![The same form after the fix: the status bar shows dashed outlines for its empty text and spacer, and the Panels button at the right](assets/box-was-the-wrong-parent/after.png)

## Lessons

- **When a fix is a copy of an earlier fix, look for the cause behind both.**
  The `Toolbar` override was a perfectly good model for `StatusBar`. Copying
  it was also the third time someone patched the same leak.
- **Ask what a base class actually gives its subclasses.** Here it gave
  three methods, all of them harmful. With nothing useful inherited, the
  `extends` was only a way for the problem to spread.
- **Test the behavior that caused the bug, not the bug.** "Replaying
  defaults changes nothing" caught a second instance in a widget that was
  never a Box. A test that only checked for a `flow` row would have missed it.
- **Look at where the button is, not just whether it exists.** The DOM had a
  button with the right label, the right size and `display: flex`. Its `y`
  coordinate was what explained the bug.
