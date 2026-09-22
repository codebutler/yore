# Wrench

A Visual Basic–style form designer. Draw a form, drop controls on it, and
save the whole project as one `.wrench` file.

## The designer

- The **Toolbox** (left) lists the pointer and every control you can place.
  Pick a control, then **click** on the form to drop it at its default size,
  or **drag** to draw it the size you want. `Escape` returns to the pointer.
- Click a control to select it; **shift-click** to add to the selection, or
  drag a marquee across the form to select several at once.
- Drag a selection to move it. A single selected control shows eight handles;
  drag one to resize. Everything snaps to the 10-pixel grid — hold `Alt` to
  place freely.
- Drag the grip in the form's bottom-right corner to resize the form itself.
- `Delete` (or `Backspace`) removes the selection; `Ctrl/⌘-A` selects every
  control.
- The status bar reads out the selection's name and geometry
  (`Button1 — 40, 60 × 100 × 30`) or the form's size.

## Properties

The **Properties** panel (right) shows everything you can set on the
selected control — or on the form itself when nothing is selected.

- The dropdown at the top picks the object to inspect: the form, or any
  control by name.
- **Alphabetic** lists every property A–Z; **Categorized** groups them
  (Appearance, Behavior, Font, Misc, Position) under bands you can fold.
- Click a property to read what it does in the strip at the bottom; drag the
  divider above it to make it taller.
- The property you last picked stays picked when you select another control,
  so you can walk through controls setting the same thing.
- With a control selected, just **start typing**: the text goes straight
  into the picked property (or Caption) — press `Enter` to keep it.
- Select several controls to edit them together. Properties they disagree on
  show blank; whatever you enter applies to all of them.
- **BackColor** and **ForeColor** start as **Theme**, which follows the
  desktop's light and dark palettes. Pick a colour to fix it; press **Theme**
  to go back.
- Names start with a capital letter and use letters, digits and underscores,
  and each name must be unique; Wrench says why when it refuses one.

## Undo

Every change — placing, moving, resizing, deleting, or setting a property —
is one step. Use the toolbar's **Undo**/**Redo**, `Ctrl/⌘-Z` and
`Ctrl/⌘-Shift-Z`, or the title menu. Keys you type into a property field
stay in that field: `Delete`, `Ctrl/⌘-A` and undo never reach the form while
you are editing text. **Revert to ▸** in the title menu goes back to an
earlier saved version.

## Controls

- **Label** — static text (`Label1`, `Label2`, …).
- **Button** — a push button (`Button1`, `Button2`, …).

Controls are named automatically. Names start with a capital letter because
that is how code will reach them later (`Button1_Click`).

## Toolbar

Wrench has no menu bar. The toolbar holds **Undo**, **Redo**, **Delete**, the
**Toolbox** and **Properties** panel toggles, and **Help** — hover a button for
its name.

## Panels

- The **Toolbox** and **Properties** toolbar buttons show or hide those
  panels; drag a panel's header to dock it elsewhere. **View ▸ Reset Layout**
  in the title menu restores the default arrangement. The arrangement is
  remembered across sessions.

## Files

- Make a new project from the desktop **New** menu, **New** in the title
  menu, or by launching Wrench from the Start menu.
- New projects start as drafts and keep themselves around across reloads;
  rename a draft (or pick Save from the title menu) to file it under
  `Documents/Wrench`.
- The title menu (click the filename in the title bar) is Wrench's only
  menu: New, Open, Save, rename, recent files, Revert, and View. Edits save
  automatically.

## Coming next

More controls, code, and Run arrive in later releases.
