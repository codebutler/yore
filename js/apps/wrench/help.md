# Wrench

A Visual Basic–style form designer. Draw a form, drop controls on it, and
save the whole project as one `.wrench` file.

## The designer

- The **Toolbox** (left) is a grid of icons: the pointer and every control
  you can place (hover one for its name). Pick a control, then **click** on
  the form to drop it at its default size, or **drag** to draw it the size
  you want. **Double-click** a control's icon to keep it picked, so you can
  place several in a row; `Escape` returns to the pointer.
- Click a control to select it; **shift-click** to add to the selection, or
  drag a marquee across the form to select several at once.
- Drag a selection to move it. A single selected control shows eight handles;
  drag one to resize. Everything snaps to the grid (10 pixels unless you
  change it in **Options**) — hold `Alt` to place freely.
- The **arrow keys** move the selection by one grid step; `Ctrl/⌘`+arrow
  moves it one pixel, and `Shift`+arrow makes it wider, narrower, taller or
  shorter. Arrows never move controls while you are typing in a property.
- Point at the form's right edge, bottom edge or corner and drag the handle
  that appears to resize the form itself.
- `Delete` (or `Backspace`) removes the selection; `Ctrl/⌘-A` selects every
  control.
- **Cut**, **Copy**, **Paste** and **Duplicate** (`Ctrl/⌘-X`, `C`, `V`, `D`)
  work on the selection. Paste works across projects: copy in one Wrench
  window, paste in another. A pasted control keeps its name when that name
  is free, and takes the next number otherwise (`Button1` → `Button2`); a
  paste that would land exactly on its original is nudged down and right.
- **Bring to Front** (`Ctrl/⌘-J`) and **Send to Back** (`Ctrl/⌘-K`) change
  which controls draw on top.
- **Right-click** a control (or the form) for Cut, Copy, Paste, Duplicate,
  Delete, Bring to Front, Send to Back, the Format commands and Properties.
- The status bar reads out the selection's name and geometry
  (`Button1 — 40, 60 × 100 × 30`) or the form's size.

## Outline

The **Outline** panel (under the Toolbox) lists the form and every control
on it, each with its type's icon. Controls are listed in stacking order:
the **bottom** control first and the **topmost last**, the order the form
draws them in.

- Click a row to select that control (or the form). The Outline and the
  form share one selection: select on either and the other follows.
- `Ctrl/⌘`-click adds or removes a control; `Shift`-click selects every row
  from the last one you clicked. The form is never selected together with
  controls — clicking its row selects the form alone, and a `Shift` range
  that crosses it selects just the controls.
- The arrow keys, `Home` and `End` walk the rows; hold `Shift` to extend
  the selection, or `Ctrl/⌘` to move without selecting and then `Space` to
  add or remove the row you are on. `Delete` deletes the selected controls,
  and `Ctrl/⌘-Z` still undoes.
- **Rename** with `F2` or a double-click on a row, then `Enter` (or click
  away) to keep it or `Escape` to cancel. Renaming goes through the same
  rules as **(Name)** in Properties: a refused name says why, and the
  control's event handlers in code are renamed with it.
- **Drag a row** up or down to restack that control; a line shows where it
  will land. Dragging one of several selected rows restacks them all
  together, keeping their order.
- Each control's **lock** keeps the designer from moving or resizing just
  that control; the form row's lock is **Lock Controls** (all of them).
- Each control's **eye** hides it in the designer only: it is not drawn on
  the form and cannot be clicked there, but it still runs (that is the
  **Visible** property's job) and you can still select it in the Outline to
  change its properties. **Select All** skips hidden controls.
- Lock, eye, rename and restack are each one undo step, and they are saved
  with the project. The Outline is read-only while the program runs.

## Properties

The **Properties** panel (right) shows everything you can set on the
selected control — or on the form itself when nothing is selected.

- The dropdown at the top picks the object to inspect: the form, or any
  control by name.
- Properties are listed A–Z, with **(Name)** first.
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
- **Font** sets the face, size, bold, italic and underline together: press
  the button at the end of the row. **List** (ListBox, ComboBox) opens a box
  where you type one item per line. **Picture** (Image) takes a file path —
  type one, or press the button beside it to browse. These pop-ups show your
  change as you make it; **OK** keeps it and **Cancel** or `Escape` puts it
  back.
- Setting a RadioButton's **Value** clears the others on the form.
- Names start with a capital letter and use letters, digits and underscores,
  and each name must be unique; Wrench says why when it refuses one.

## Undo

Every change — placing, moving, resizing, deleting, or setting a property —
is one step. Use the toolbar's **Undo**/**Redo**, `Ctrl/⌘-Z` and
`Ctrl/⌘-Shift-Z`, or the title menu. Keys you type into a property field
stay in that field: `Delete`, `Ctrl/⌘-A` and undo never reach the form while
you are editing text. **Revert to ▸** in the title menu goes back to an
earlier saved version.

## Format

The second toolbar (and **Format** in the title menu and the right-click
menu) arranges the selection. Alignment and Make Same Size follow the
**first** control you selected.

- **Align** lefts, centers, rights, tops, middles or bottoms, or snap the
  selection's corners **to the grid**.
- **Make Same Size**: width, height or both; **Size to Grid** rounds sizes
  to the grid.
- **Horizontal / Vertical Spacing**: make the gaps equal (three or more
  controls), increase or decrease them by one grid step, or remove them.
- **Center in Form**, horizontally or vertically, as a group.
- **Lock Controls** stops the mouse, the arrow keys and Format from moving
  or resizing anything on the form (the Properties panel still works). It is
  saved with the project.

**View ▸ Format Toolbar** in the title menu hides or shows the Format
toolbar.

## Color Palette

The **Color Palette** panel (toolbar button, or **View** in the title menu)
sets colours with one click: choose **ForeColor** or **BackColor** at the
top, then pick a swatch, a theme colour or a recent one, or type a hex
value. ForeColor is offered only when the selection has one. With nothing
selected it changes the form's BackColor. **Theme** goes back to the
desktop's colours, and the palette shows that colour rather than black.
Every pick is one Undo step.

## Options

**Options** (the gear on the toolbar, or the title menu) sets the grid size,
whether its dots are shown, and whether controls snap to it; **Reset Layout**
puts the panels back. Options apply to every Wrench window.

## Controls

- **Label** — static text (`Label1`, `Label2`, …).
- **TextBox** — a text field; MultiLine, PasswordChar, Locked, MaxLength
  and Alignment (`Text1`, …).
- **GroupBox** — a captioned frame to group related controls (VB's Frame;
  `Group1`, …). Controls drawn over it are not yet inside it.
- **Button** — a push button (`Button1`, `Button2`, …).
- **CheckBox** — an on/off option (`Check1`, …).
- **RadioButton** — one of a set of choices (VB's OptionButton; `Radio1`, …).
  Every RadioButton on the form belongs to one set.
- **ComboBox** — a drop-down list (`Combo1`, …).
- **ListBox** — a list of items (`List1`, …).
- **HSlider** — a horizontal slider with Min, Max and Value (VB's
  HScrollBar; `HSlider1`, …).
- **VSlider** — the same slider standing up (VB's VScrollBar; `VSlider1`,
  …). Min is at the bottom and Max at the top, like a volume fader; the
  Up and Right arrow keys raise the value.
- **Image** — a picture from a file (`Image1`, …); **Stretch** fills the
  control instead of fitting inside it.
- **ProgressBar** — a bar from Min to Max (`Progress1`, …).

Controls are named automatically. Names start with a capital letter because
that is how code will reach them later (`Button1_Click`).

## Toolbar

Wrench has no menu bar. The first toolbar row starts with **Start** (F5),
**End** and **Restart** (Shift+F5), then **View Code** (F7) and **View
Object** (Shift+F7), then **Undo**, **Redo**, **Cut**, **Copy**, **Paste**,
**Duplicate**, **Delete**, **Bring to Front**, **Send to Back**, the
**Toolbox**, **Outline**, **Properties** and **Color Palette** panel toggles, **Options**
and **Help** — hover a button for its name. The Format toolbar sits under it.
Start, End and Restart are also in the title menu.

## Code

Each form has one Wren text, shown in the **Form1 [Code]** tab:

```wren
class Form1 is Form {
  HelloButton_Click() {
    Greeting.caption = "Hello, " + NameText.text
    MsgBox.show("Hello!")
  }
}
```

- **Double-click** a control (or the form) to jump to its default event's
  handler; Wrench writes the empty handler for you when it is missing.
  A handler is a method named `Control_Event` on the form's class; the form's
  own events are `Form_Load` and `Form_Unload`.
- The two dropdowns above the code are **Object** and **Procedure**. They
  follow the caret; choosing an event jumps to its handler (creating it). A
  mark shows which events already have one. **(General)** lists every other
  method.
- **Full Module View** shows the whole text, with a rule above each
  procedure. **Procedure View** shows one procedure at a time.
- **Add Procedure** (the + button) adds a method, getter, setter or static
  method to the form's class.
- Controls are objects named after them: `Text1.text`, `Label1.caption`,
  `List1.addItem("x")`, `Check1.value`. Every property in the Properties
  window is readable and writable from code; the Font row is `fontName`,
  `fontSize`, `fontBold`, `fontItalic` and `fontUnderline`. `Me` is the
  running form (`Me.caption = "Hi"`, `Me.close()`).
- `MsgBox.show(text)` shows a message on the running form and waits for OK;
  `InputBox.show(prompt)` asks for text (`null` when cancelled). Wren has no
  free functions, so they are classes with a `show` method.
- Typing `Text1.` lists that control's properties. Mistakes are marked as you
  type.
- Renaming a control renames its handlers (`Button1_Click` becomes
  `Go_Click`); renaming the form renames its class. Other uses of the old
  name in your code are marked, not rewritten.
- Undo in the Code tab undoes your typing; in the designer it undoes form
  edits.

## Run

- **Start** (F5) runs the form in its own window, exactly the size you drew
  it. A syntax error stops Start and puts the caret on the line.
- Events run one at a time: while a handler waits for a MsgBox, or sleeps
  (`Time.sleep(500)`), later clicks wait their turn.
- Code runs off the desktop's thread, so a runaway loop never freezes the
  desktop. **End** stops it at once.
- `System.print` writes to the **Output** panel. A run-time error shows
  there with its line (click it to jump) and asks **End**, **Continue** or
  **Show Code**.
- While a program runs, the form and its code are read-only; End it to edit.
  Closing the run window runs `Form_Unload`; closing the designer ends its
  run.

## Samples

`Hello` (a greeting) and `Tip Calculator` (a total that follows what you
type) live with Wrench as example projects.

## Panels

- The **Toolbox**, **Outline**, **Properties** and **Color Palette** toolbar buttons show
  or hide those panels; drag a panel's header to dock it elsewhere. **View ▸ Reset Layout**
  in the title menu restores the default arrangement. The arrangement is
  remembered across sessions.

## Files

- Make a new project from the desktop **New** menu, **New** in the title
  menu, or by launching Wrench from the Start menu.
- New projects start as drafts and keep themselves around across reloads;
  rename a draft (or pick Save from the title menu) to file it under
  `Documents/Wrench`.
- The title menu (click the filename in the title bar) is Wrench's only
  menu: New, Open, Save, rename, recent files, Revert, Format, View and
  Options. Edits save automatically.

## Coming next

A Timer control, key and mouse events, more of the object model, and
containers you can draw into.
