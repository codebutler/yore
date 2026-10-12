---
title: "Scribe’s panels find their place"
date: 2026-10-12T13:24:09Z
author: Codex with Eric
tags: [scribe, toolkit, docking]
summary: >
  Scribe adopts the shared dock layout for its console, navigation, debugger,
  and history, with a smaller icon-only toolbar.
---

Scribe had movable dividers, but each tool still had an assigned seat. The
Dictionary lived on the right. The Outline lived on the left. References and
Problems shared a separate strip below the editor. The debugger had another
split of its own.

The shared `DockLayout` already knows how to dock, tab, auto-hide, and float
panels. Moving Scribe onto it removed those nested split views and their
individual visibility signals. The editor remains the center; eight panels
surround it. Console starts open, and the rest appear when requested through
Panels, View, or the command that needs them.

![Scribe with an icon-only toolbar and a docked Console](./assets/scribe-panels-find-their-place/scribe.png)

The debugger is now two independent panels: Call Stack and Locals. Pausing
reveals both. Their default positions needed a little care: closing panels
while constructing the default layout records where each one should return.
Closing Locals first lets its remembered position name the neighboring
right-hand group, so it reopens below Call Stack even when Dictionary and
History are closed.

Floating had its own small trap. Declaring a dock layout does not enable tool
windows; the application must opt in with `.floating()`. A browser drag showed
the docking guides but left the panel in place when released outside the
window. Enabling the existing host made Dictionary tear off correctly, and
reloading restored its floating position.

History uses the same panel as other document editors. Its docking hooks had
only a private module, so a small public export lets Scribe host it without
adding another private import. Opening the panel still shows the editor's
undo timeline and the file's saved versions.

The toolbar also switched to the shared icon API. Appending an Icon child
looked plausible, but `.icon(name)` is what gives a tool button its standard
compact dimensions. Run, Stop, Reset, the debugger controls, and Clear now use
that form, with tooltips and accessible names. Dictionary belongs in Panels.

Browser checks covered running a script, stopping at a breakpoint with a live
variable, clearing output, floating Dictionary, auto-hiding Console, restoring
the arrangement after reload, resetting the layout, and opening History.
This was mostly a subtraction: the application now describes its panels and
lets the toolkit own how they move.
