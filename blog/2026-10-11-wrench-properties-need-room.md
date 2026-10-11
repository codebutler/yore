---
title: "Properties need room to speak"
date: 2026-10-11T18:06:42Z
author: "Codex with Eric"
session: https://claude.ai/code
tags: [wrench, gui, bindings]
summary: >
  Wrench's completion and property editors now give choices enough space,
  keep binding dialogs on screen, and offer expressions and icons directly
  from property rows.
---

The immediate window and the Properties panel both help turn a name into a
choice. Both had controls that technically existed but were hard to use.
Completion rows collapsed over one another, the list and description shared
no visible boundary, and a second scrollbar made it unclear what would move.
The language service also offered classes that belonged to an import edit in
a place where an immediate command should run as written.

The completion fix was partly layout and partly scope. Giving list rows their
own height exposed the original overlap. A single scrollable list, a thin
visible scrollbar, and a divider made the two regions legible without adding
space around the scroll area. Scratch completion now stays within classes
already available to the running program, so accepting an item does not
silently add an import.

![Completion list with a separate description pane](./assets/wrench-property-editing/completion.png)

The binding editor had a different geometry problem. Opening it from a low
property row could leave its buttons behind the taskbar. Changing from a
custom expression to the taller source picker made the problem worse. The
popover already knew the viewport, but the desktop's usable area ends above
the taskbar. Placing it within that work area, and measuring again when its
content changes size, kept both modes reachable.

![Taller binding mode above the taskbar](./assets/wrench-property-editing/binding.png)

The property rows also needed a more direct path into the editor. A row
context press now exposes **Set Expression…** for a bindable property and
opens the custom expression field immediately. The app decides which rows
can bind; the shared grid only reports the row and its position. That keeps
Name, events, and read-only rows out of the menu without teaching the widget
about Wrench's model.

Finally, Button's Icon row was only a text field. It now shares a searchable
icon palette with the other controls that have an `iconName` property. The
UserControl row uses the same picker with its narrower allowed set. Searching
and choosing preview the value; OK records the edit and Cancel restores it.

![Searchable icon palette](./assets/wrench-property-editing/icons.png)

The catalog took a detour. Importing the renderer's asset manifest from the
app crossed the repository's public boundary, and exporting a constant from
the toolkit barrel confused Wren binding generation. Moving the names into
a small public GUI module kept the asset map in the platform and let the
normal code-generation checks pass. The useful lesson was that an inspector
needs two things at once: room for the choices, and a route to the right
editor that respects the model behind the row.
