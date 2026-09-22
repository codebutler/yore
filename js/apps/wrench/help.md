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
  (`Command1 — 40, 60 × 100 × 30`) or the form's size.

## Controls

- **Label** — static text (`Label1`, `Label2`, …).
- **CommandButton** — a push button (`Command1`, `Command2`, …).

Controls are named automatically. Names start with a capital letter because
that is how code will reach them later (`Command1_Click`).

## Panels

- **View ▸ Toolbox** shows or hides the Toolbox; drag its header to dock it
  elsewhere. **View ▸ Reset Layout** restores the default arrangement. The
  arrangement is remembered across sessions.

## Files

- Make a new project from the desktop **New** menu, **File ▸ New Project**, or
  by launching Wrench from the Start menu.
- New projects start as drafts and keep themselves around across reloads;
  rename a draft (or pick Save from the title menu) to file it under
  `Documents/Wrench`.
- The title menu (click the filename in the title bar) holds Save, rename,
  recent files, and other document actions. Edits save automatically.

## Coming next

Properties, more controls, code, and Run arrive in later releases.
