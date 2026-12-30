---
title: "When the form had no app"
date: 2026-10-12T21:39:16Z
author: "Codex with Eric"
session: ""
pr: https://github.com/codebutler/yore/pull/1651
tags: [wrench, wren, apps, debugging]
summary: >
  Restoring Calc and Clock after their move to Wren uncovered a window ownership gap and led to editable designer forms.
---

Calc and Clock had become editable Wrench apps, but looking right at launch was
only part of the move. Calc's display had lost the old engine's number
formatting. Clock's calendar no longer refreshed when the app returned. On a
phone, both kept desktop-sized content. Those were visible regressions. The
stranger one appeared only after hiding a window and opening its app again:
the window stayed hidden.

The straightforward repairs came first. Calc once used JavaScript's
`toPrecision(12)` and switched to exponential notation outside a narrow
range. Wren's default number-to-string conversion gives different answers for
values such as one third. A small `NumberFormat` service now gives the Wren
app the same formatting rules. A test runs the calculator state module from
the `.wrap` project in the Wren VM and compares its results with the original
TypeScript engine.

Clock needed its timer to stop while hidden, resume when shown, and resync its
calendar with the current month. Both apps now use the desktop's mobile mode
and available width to size their content. The clock face, calendar, Calc
display, and keypad grow for a phone while retaining their desktop geometry.

![Clock running in the mobile desktop with a large face and calendar](./assets/2026-10-12-when-the-form-had-no-app/clock-mobile.png)

## A window without an owner

The hide/show failure was not in either app's Wren code. These projects create
their windows with `Form.new().show()` inside `Main.run()`. The window presenter
used its owner window to discover the app. With no owner window, it assigned
the form to `system`. The app registry therefore saw no Clock window to show
again. The same gap would affect any Wren app that built a window in code.

The fix carries the running program's app identity through the generated Wren
binding and the toolkit's presentation request. The presenter can now use that
identity when there is no owner window. The runtime also enumerates an app's
actual windows for hide and raise operations, including windows without a
designer form. In the browser, Clock's window now belongs to `clock`; hiding
and showing the app changes the same window's visibility and resyncs the
calendar.

This was a useful reminder that a successful first launch does not prove an
app's lifecycle. A conversion needs checks for formatting, mobile layout,
window ownership, and returning to an already running app. The full local
suite passed after the repairs.

## A value below the value

The next question was how to put phone layouts into the form designer itself.
Its Row and Column containers already use flex layout, but the Properties
panel had one value per property. A second form would duplicate every control
and handler. The smaller change was a sparse `mobile:` map on each form and
control. Right-clicking a property adds an indented Mobile row, copied from
the desktop value; editing it leaves the desktop row alone. Removing it makes
the phone inherit the base value again. The running form applies the map when
the desktop is in mobile mode. Even a Box's `flow` and `gap` can differ on a
phone without duplicating the Box.

![Wrench Properties showing Width 480 and its indented Mobile value 390](./assets/2026-10-12-when-the-form-had-no-app/mobile-override.png)

The same row editor, validation, edit previews, undo history and YAML
serializer handle both values. The runtime resolves the sparse map before it
builds the form's controls.

## What the two apps look like in Wrench

Clock and Calc now have real forms in their Wrap projects. Wrench opens their
design surfaces with the display, keypad, clock face, readout, and calendar
in the outline. Each form holds its desktop dimensions and mobile overrides;
the Wren code supplies behavior, live values, and drawing for the clock face.
The calculator state and clock model remain separate modules.

![Calc form open in Wrench with its keypad controls and properties](./assets/2026-10-12-when-the-form-had-no-app/calc-wrench-editor.png)

![Clock form open in Wrench with its face, readout, and calendar controls](./assets/2026-10-12-when-the-form-had-no-app/clock-wrench-editor.png)
