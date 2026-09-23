# Wrench

A Visual Basic–style form designer. Draw forms, drop controls on them, write
modules of code, and save the whole project as one `.wrench` file.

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

### Containers

A **GroupBox** or **PictureBox** holds the controls drawn inside it, as a
Frame did in VB6. Containers can hold other containers.

- **Draw into** a container: pick a control and draw (or click) inside it.
- **Drag into or out of** one: drop a control over a container to put it
  inside (the container is outlined while you hover), or drag it out onto
  the form. It keeps its place on screen.
- A control inside a container is positioned from the container's top-left
  corner: its **Left** and **Top** count from there, as in VB6. It moves,
  hides and is clipped with the container, and at run time a disabled
  container makes everything inside it unusable.
- The RadioButtons in one container are one set; each container (and the
  form itself) has its own.
- **Copy**, **Cut**, **Duplicate** and **Delete** take a container's
  contents with it. **Paste** with a container selected puts the copies
  inside it; with nothing selected they land on the form.
- **Bring to Front** and **Send to Back** restack a control among the
  others in its own container. The Format commands work on controls that
  share a container, and **Center in Form** centres them in it.
- A marquee drawn on the form selects the form's own controls; click to
  select one inside a container.

### Rows and columns

A **Row** lays the controls inside it out from left to right, a **Column**
from top to bottom — you do not place them, the box does. Rows and columns
can hold other rows, columns and containers.

- Draw a control into a Row or Column, or drag one in: a line shows where
  it will go among the others. Drag within the box to change the order;
  drag out to place it on the form again.
- The box's **Spacing** is the gap between its controls, **Padding** the
  space inside its edges; **Justify** packs them at the start, centre or end
  (or spreads them out), and **Align** places them across the box —
  **Stretch** makes them all fill it.
- Each control inside has **Sizing**: **Fixed** keeps its Width (in a Row)
  or Height (in a Column); **Fill** takes the free space and stretches
  across; **Grow** takes a share of the free space by its **Weight**.
  **Left** and **Top** are read-only there (the box places it), and so is
  any Width or Height its Sizing does not use.
- The box is invisible when the program runs unless **BorderStyle** gives it
  a border; the designer outlines it with a dashed line.

### Anchors

Every control that is not in a Row or Column has an **Anchor**: the edges of
its container (the form, a GroupBox, a PictureBox) it keeps its distance to
when that container changes size. The default is Top, Left — it stays put.

- Right (or Bottom) keeps it that far from the right (or bottom) edge.
- Left **and** Right stretches it with the container; Top and Bottom
  likewise. All four edges make it grow in both directions.
- None keeps its place relative to the middle.
- Drag the form's resize handle in the designer to see the anchored
  controls move with it; letting go keeps the result (one undo step).
  Resizing a GroupBox or PictureBox does the same for what is inside.
- At run time, resizing a sizable form's window moves them live, and
  **Form_Resize** runs (also when the form first shows, and when code sets
  `Me.width` / `Me.height`).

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
- Controls inside a GroupBox or PictureBox are listed under it (open or
  close it with its arrow).
- **Drag a row** up or down to restack that control among its container's
  controls; a line shows where it will land. Dropping it among another
  container's rows moves it into that container, where it was on screen. Dragging one of several selected rows restacks them all
  together, keeping their order.
- Each control's **lock** keeps the designer from moving or resizing just
  that control; the form row's lock is **Lock Controls** (all of them).
- Each control's **eye** hides it in the designer only: it is not drawn on
  the form and cannot be clicked there, but it still runs (that is the
  **Visible** property's job) and you can still select it in the Outline to
  change its properties. **Select All** skips hidden controls.
- Lock, eye, rename and restack are each one undo step, and they are saved
  with the project. The Outline is read-only while the program runs.
- **In front of a Code tab** the Outline lists that file's classes and their
  methods instead. Click one (or walk them with the arrow keys) to put the
  caret on it; double-click or Enter to go there. The row the caret is in is
  the highlighted one, and this list works while the program runs too.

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
- Setting a RadioButton's **Value** clears the others in its container (the
  form, or the GroupBox/PictureBox it sits in).
- Names start with a capital letter and use letters, digits and underscores,
  and each name must be unique; Wrench says why when it refuses one.
- **Group** puts the control in a named set that code gets back as a list:
  `this.group("digits")` (see [Shared handlers and groups](#shared-handlers-and-groups)).
- Under the properties, **Events** lists the control's events. Each says
  which method handles it: **(default)** is the control's own
  `Name_Event` handler, any method of the form can be picked instead, and
  **New handler…** asks for a name, writes `name(e) { }` and opens it.
  Select several controls — of any types — and pick once to give them all
  the same handler.

## Undo

Every change — placing, moving, resizing, deleting, or setting a property —
is one step. Use the toolbar's **Undo**/**Redo**, `Ctrl/⌘-Z` and
`Ctrl/⌘-Shift-Z`, or the title menu. Keys you type into a property field
stay in that field: `Delete`, `Ctrl/⌘-A` and undo never reach the form while
you are editing text. **Revert to ▸** in the title menu goes back to an
earlier saved version, as one undoable step.

**History** (the clock button, or History in the title menu) opens the
History panel next to Properties. Every step has a name — "Add Button1",
"Move 3 controls", "Caption → OK", "Rename Button1 → OK", "Align Lefts" —
and clicking one jumps there; saved versions are listed above them. The
panel follows the tab in front: a Code tab shows its typing steps, a
designer its form's steps (each form keeps its own history).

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

## Options

**Options** (the gear on the toolbar, or the title menu) sets the grid size,
whether its dots are shown, and whether controls snap to it; **Reset Layout**
puts the panels back. Options apply to every Wrench window.

## Controls

- **Label** — static text (`Label1`, `Label2`, …).
- **TextBox** — a text field; MultiLine, PasswordChar, Locked, MaxLength
  and Alignment (`Text1`, …).
- **PictureBox** — a picture, a drawing surface and a container
  (`Picture1`, …). See *Drawing* below.
- **GroupBox** — a captioned frame that holds related controls (VB's Frame;
  `Group1`, …).
- **Button** — a push button (`Button1`, `Button2`, …).
- **CheckBox** — an on/off option (`Check1`, …).
- **RadioButton** — one of a set of choices (VB's OptionButton; `Radio1`, …).
  The RadioButtons in one container are one set.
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
- **DirList** — the folders from `/` down to **Path**, and the folders
  inside it (VB's DirListBox; `Dir1`, …). Double-click a folder to open it:
  **Path** changes and **Change** runs.
- **FileList** — the files in **Path** that match **Pattern** (`*.txt;*.md`;
  `*.*` is everything), by name (VB's FileListBox; `File1`, …). **FileName**
  is the selected file; `listCount` and `item(i)` read the list. A classic
  pair: `Dir1_Change() { File1.path = Dir1.path }`.
- **Shape** — a rectangle, square, oval, circle, rounded rectangle or
  rounded square, with FillStyle (Transparent or Solid), FillColor,
  BorderColor, BorderStyle and BorderWidth (`Shape1`, …).
- **Line** — a line across its rectangle: horizontal, vertical, or either
  diagonal (**Direction**), with BorderColor and BorderWidth (`Line1`, …).
- **Row** and **Column** — boxes that lay their controls out in a line (see
  *Rows and columns*; `Row1`, `Column1`, …).

Shape and Line only draw: they have no events and never take the focus.

Controls are named automatically. Names start with a capital letter because
that is how code will reach them later (`Button1_Click`).

## Toolbar

Wrench has no menu bar. The first toolbar row starts with **Start** (F5),
**End**, **Restart** (Shift+F5), **Apply Code Changes** and **Make App…**, the debugger's
**Break**, **Step Into**, **Step Over**, **Step Out**, **Toggle Breakpoint** and
**Quick Watch**, then **View Code** (F7) and **View
Object** (Shift+F7), then **Undo**, **Redo**, **Cut**, **Copy**, **Paste**,
**History**, **Duplicate**, **Delete**, **Bring to Front**, **Send to Back**, the
**Toolbox**, **Outline** and **Properties** panel toggles, **Print…**
(Ctrl/⌘+P), **Options** and **Help** — hover a button for its name. The Format toolbar sits under it.
Start, End and Restart are also in the title menu, and every debugger
command is in its **Debug** submenu.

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
  own events are `Form_Load`, `Form_Unload`, `Form_Resize`, `Form_Click`,
  `Form_KeyDown` and friends.
- Some events come with **arguments**, and the stub Wrench writes declares
  them: `Text1_KeyDown(keyCode, shift)`, `Text1_KeyPress(key)`,
  `Image1_MouseDown(button, shift, x, y)`. `keyCode` compares with `Keys`
  (`if (keyCode == Keys.enter) …`), `shift` is a bitmask (`shift &
  Modifiers.ctrl != 0`), `button` uses `Mouse.left`/`right`/`middle`, and
  `x`/`y` are pixels from the control's corner. A handler may declare fewer
  arguments than the event has; it gets the first ones. The form hears every
  key pressed in its window (`Form_KeyDown`), whichever control has the
  focus.
- Controls also have `GotFocus`/`LostFocus`, `MouseMove`/`MouseUp`/`KeyUp`,
  and (where it means something) `DblClick`.
- The two dropdowns above the code are **Object** and **Procedure**. They
  follow the caret; choosing an event jumps to its handler (creating it). A
  mark shows which events already have one. **(General)** lists every other
  method.
- The code shows with a rule above each procedure. Every class and method
  **folds**: click the arrow beside its first line (or Ctrl+Shift+[ and
  Ctrl+Shift+], ⌘+Option+[ and ] on a Mac) to hide its body and show `{…}`. **Collapse All** folds every method,
  leaving the list of them readable; **Expand All** opens everything again.
- **Hover** over a name to see what it is: one of your own methods shows how
  it is called, the `//` comment lines above it and where it is declared;
  a control, `Me`, a Wrench class or a library call shows its description,
  with **Open in Help**, which opens that class's page — a Wrench class, a
  Desktop Library class like `VFS` or `Clipboard`, or an app's class like
  `Calc` (the App Classes page). While the program is
  stopped, a hover shows the value instead (see Debugging).
- **Go to Definition** (F12, or right-click a name) jumps to one of your own
  methods or classes — `refresh_()`, `Me.total`, `Contacts.load()` in a
  module, `Forms.Card`. It opens that file's Code tab. The right-click menu
  also has **Open in Help**, **Toggle Breakpoint** and **Toggle Bookmark**.
- **Add Procedure** (the + button) adds a method, getter, setter or static
  method to the form's class.
- Controls are objects named after them: `Text1.text`, `Label1.caption`,
  `List1.addItem("x")`, `Check1.value`. Every property in the Properties
  window is readable and writable from code; the Font row is `fontName`,
  `fontSize`, `fontBold`, `fontItalic` and `fontUnderline`. `Me` is the
  running form (`Me.caption = "Hi"`, `Me.close()`).
- **Setting a property from code raises its default handler**, as VB6 does:
  `Text1.text = "x"` runs `Text1_Change`, `List1.listIndex = 2` runs
  `List1_Click`, `Check1.value = true` runs `Check1_Click`, a slider's
  `value` runs `_Change`, and a Label's `caption` runs `Label1_Change`. The
  handler runs right there, inside the assignment; setting the value it
  already has raises nothing. A shared handler or an `on<Event>` function
  (below) never runs from code setting a property — only from the user.
- Methods: `Text1.setFocus()`, `Button1.move(left, top)` (or with width and
  height), `Button1.zOrder()` / `zOrder(1)`, and for lists `addItem(text)`,
  `addItem(text, index)`, `removeItem(index)`, `item(index)`, `clear()`,
  `listCount`.
- `MsgBox.show(text)` shows a message on the running form and waits for OK.
  With more arguments it asks a question and returns the button chosen:
  `MsgBox.show("Save?", "Editor", MsgBox.yesNoCancel, MsgBox.question)`
  returns `MsgBox.yes`, `MsgBox.no` or `MsgBox.cancel` (plain strings:
  `"yes"`…). Button sets: `ok`, `okCancel`, `yesNo`, `yesNoCancel`,
  `retryCancel`, `abortRetryIgnore`; icons: `info`, `warning`, `error`,
  `question`.
- `InputBox.show(prompt)`, `InputBox.show(prompt, title)` and
  `InputBox.show(prompt, title, default)` ask for text (`null` when
  cancelled). Wren has no free functions, so these are classes with a
  `show` method.
- `Program.title` and `Program.path` name the project; `Program.end()` ends
  the program at once; `Program.beep()` beeps. `Screen.width` and
  `Screen.height` are the desktop's size. `Color.red`, `Color.rgb(255, 128,
  0)` and `Color.theme` are values for colour properties; `Align.center` for
  Alignment.
- **Calling your own handler** from code needs `this.` (or `Me.`):
  `this.StartButton_Click()`. A capitalised bare name means a variable in
  Wren, so `StartButton_Click()` alone does not compile.
- Typing `Text1.` lists that control's properties and methods, with a line
  of help beside the one highlighted; `Me.` lists the form's and your own
  methods; the start of a handler name (`Button1_K`) offers the events with
  their arguments. Mistakes are marked as you type.
- **Bookmarks**: the bookmark buttons above the code toggle one on the
  caret's line, jump to the next or previous (wrapping around), and clear
  them all. They follow the text as you edit.

### Shared handlers and groups

One method can handle the events of many controls — a keypad's buttons, a
board's squares. Pick it in the **Events** rows of Properties (select the
controls together and pick once). A shared handler gets **one argument, an
Event**, instead of the event's own arguments:

```wren
digitClick(e) {
  Display.caption = Display.caption + e.sender.caption
}
```

- `e.sender` is the control the event happened to; `e.type` is the event's
  name (`"Click"`, `"KeyDown"` …).
- Mouse events add `e.x`, `e.y` and `e.button` (`Mouse.left`, `right`,
  `middle`); key events add `e.key` (`"Enter"`, `"a"`; for KeyPress the
  character typed) and `e.keyCode`; both add `e.shift`, `e.ctrl` and `e.alt`
  as true/false. What an event does not carry is `null`.
- Drag and drop events give their **DragEvent**, which is an Event too
  (`e.data`, `e.accept()`, `e.paths` …): a shared `anyDrop(e)` or
  `List2.onDrop {|e| … }` works like a `List2_Drop(e)` handler.
- Controls without a pick keep their default `Name_Event` handler, with its
  own arguments.
- **Group** (a property) collects controls into a list:
  `this.group("digits")` is every control on the form whose Group is
  `digits`, in Tab order — a real Wren List (`for (b in this.group("digits"))
  b.enabled = false`). `this.controls` lists them all.

### Controls made in code

Every control type makes new controls while the program runs. A new control
is an ordinary object with its type's default properties, on no form until
you add it:

```wren
Form_Load() {
  for (i in 0...9) {
    var b = Button.new()
    b.move(10 + i * 30, 50, 28, 28)
    b.caption = (i + 1).toString
    b.group = "keys"
    b.onClick {|e| Display.caption = Display.caption + e.sender.caption }
    this.add(b)
  }
}
```

- `this.add(b)` puts it on the form at its Left/Top; a GroupBox, PictureBox,
  Row or Column has `add` too. `b.remove()` takes it off again (it keeps its
  properties and handlers, and can be added back).
- `b.onClick {|e| … }` handles an event with a function that gets the same
  Event a shared handler does; every event has one (`onKeyDown`,
  `onMouseMove` …). `b.onClick("digitClick")` hands it to a method of the
  form instead, and `b.onClick(null)` goes back to the designer's handler.
  These work on the controls you placed in the designer, too.
- A control made in code has no name (`b.name` is `null`), so it has no
  default `Name_Event` handler: give it `on<Event>` handlers, and keep it
  in a variable, a List or a Group. A function remembers the variables
  around it, so `var at = i` before `b.onClick {|e| open(at) }` gives each
  square its own number.
- Controls made in code go away when their form is closed (unloaded).
- **Insert File** (the page button) types a file's text in at the caret.
- Renaming a control renames its handlers (`Button1_Click` becomes
  `Go_Click`); renaming the form renames its class. Other uses of the old
  name in your code are marked, not rewritten.
- Undo in the Code tab undoes your typing; in the designer it undoes form
  edits.

## Projects

A project is its forms and its code-only **modules**, all in one `.wrench`
file.

- The **Project** panel (the Project Explorer) lists them. Double-click a
  form (or press Enter) to open its designer, a module to open its code; the
  panel's buttons are **View Code**, **View Object**, **Add Form**, **Add
  Module** and **Remove**, and its right-click menu adds **Rename** (F2),
  **Set as Startup** and **Project Properties…**. Add Form, Add Module and
  Project Properties are in the title menu too.
- Each form has a **Design** tab and a **Code** tab, and each module a Code
  tab. Close any tab; the Project panel opens it again. F7 shows the code of
  what is in front, Shift+F7 the active form's designer. The Toolbox,
  Properties and Outline work on the form you last had in front.
- **Renaming** a form renames its class line; renaming a module renames its
  class (`class Module1` becomes `class Store`). A project is compiled as one
  piece of Wren, so every form, control and module name is used once in the
  whole project: two forms can't both have a `Button1` (a new control takes
  the next free number).
- **Removing** a form or module asks first, and can't be undone. A project
  keeps at least one form.
- **Project Properties…** sets the project's **Name** (what `Program.title`
  says; blank means the file's name), a **Description**, and the **Startup
  Object**: the form that opens first (the play mark in the Project panel),
  or `Main.run()` — a module that declares `class Main` with a
  `static run()` runs that instead, and shows forms itself.
- A form's **StartUpPosition** (in Properties) says where its window opens:
  **Center Screen** (the default) centres it, **Manual** puts it at its
  **Left** and **Top**, and **Windows Default** lets the desktop place it.

### Forms and modules in code

```wren
class Book is Form {
  AddButton_Click() {
    var card = Forms.Card
    card.open({"name": ""})   // a method you wrote on Card
    card.show(true)           // modal: waits here until Card hides
    if (card.ok) Contacts.add(card.contact)
  }
}
```

- `Forms.<Name>` is one of the project's forms (`Forms.Card`). Your form's
  class can't answer `Card.show()` itself — Wren doesn't inherit statics —
  so `Forms` is where the forms live.
- `show()` loads the form (its `Form_Load` runs, once) and opens its window;
  `show(true)` opens it **modally**: its window is a sheet on the form that
  asked, every other form waits, and the next line runs once it is hidden or
  closed. `hide()` hides it and keeps its controls as they are; `load()`
  loads it without showing; `close()` runs `Form_Unload` and unloads it —
  shown again later, it starts fresh from the designer. `visible` reads (and
  sets) whether it shows.
- Using any control or property of a form that isn't loaded loads it first,
  `Form_Load` included, as VB does.
- Controls are reached by name from anywhere: `Text1` is the same control in
  every form's code and every module. `Me` is the form whose event is
  running.
- A module's classes (`class Contacts`, with `static` methods) are shared by
  every form. The whole project compiles together, so any file can use a
  class declared in another.
- The program ends when no form is loaded any more — closing the last
  window, or `close()` on the last form.

## Menus

A form's menu is its **titlebar menu**, like every pc app's: there is no
menubar inside the form. Build it in the **Menu Editor** panel (its toolbar
button, or **Menu Editor** in the title's menu):

- **Add Item** puts a new item after the selected one; **Add Separator** a
  line. **Indent** moves an item into the submenu of the item above it,
  **Outdent** back out; **Move Up**/**Move Down** reorder. You can also drag
  rows, and press F2 to retype an item's text.
- The grid below sets the selected item's **Text**, **(Name)**, **Checked**,
  **Enabled**, **Visible**, **Shortcut** (`Ctrl+S`, `Ctrl+Shift+Z`, `Alt+X`,
  `F5` — Ctrl means ⌘ on a Mac), **Handler** and **Tag**.
- A new item's name follows its text — "Open" under File is `FileOpen` —
  until you rename it.

Every change is one step in **History**, so Undo takes it back. The Outline
lists the menu under the form's controls.

The designed form shows a ▾ beside its title when it has a menu. Click the
title to see the menu; click an item to open its handler in the code.

### Menus in code

An item's Click handler is `<Name>_Click(event)`; `event.sender` is the item:

```wren
ViewWordCount_Click(event) {
  event.sender.checked = !event.sender.checked
  Count.visible = event.sender.checked
}
```

Give several items the same **Handler** (a method name) and one method
serves them all — `event.sender.tag` tells them apart. An item can also
take a function, which wins over a named handler:

```wren
FileExit.onClick {|event| this.close() }
```

Code can set `text`, `checked`, `enabled`, `visible`, `shortcut` and `tag`;
the menu shows the change the next time it opens. `Menu.new(text)` makes an
item in code (`Menu.new(text) {|event| … }` with its handler), and
`add(item)`, `add(item, index)`, `remove(item)`, `clear()` and `items` edit
an item's submenu — a File ▸ Recent list, say.

`this.popup(menu)` pops a menu up at the mouse — a Menu shows its items, or
pass a List of Menus. `this.popup(menu, x, y)` puts it at a point in the
form. Any menu works: a hidden top-level item makes a handy right-click
menu.

```wren
Form_MouseUp(button, shift, x, y) {
  if (button == Mouse.right) this.popup(Edit)
}
```

A shortcut clicks its item while the form has the focus, if the item and
the menus it is in are enabled and visible. The browser keeps a few keys for
itself (Ctrl+N, Ctrl+T, Ctrl+W).

The **Resizable Notes** sample has a File menu with shortcuts and a Recent
list made in code, a checked View item, and an Edit menu that pops up on a
right-click.

## Run

- **Start** (F5) runs the startup object: the startup form opens in its own
  window, exactly the size you drew it, where its StartUpPosition says; or
  `Main.run()` runs. A syntax error in any form or module stops Start and puts
  the caret on the line.
- Events run one at a time: while a handler waits for a MsgBox, or sleeps
  (`Time.sleep(500)`), later clicks wait their turn.
- Code runs off the desktop's thread, so a runaway loop never freezes the
  desktop. **End** stops it at once. A handler that runs for about five
  seconds without returning brings up "… is not responding": **End** stops
  just that handler (Output says "Ended (not responding)") and the form keeps
  running; **Wait** gives it more time.
- `System.print` writes to the **Immediate** window. Its command line runs a
  line of Wren inside the running program, between events: `Text1.text =
  "hi"` changes the live form, and a bare expression (`List1.listCount`)
  prints its value.
- The **Output** panel logs each run. A run-time error stops the program on
  the line that failed and asks **End**, **Debug** or **Continue**: Debug
  is break mode on that line (see Debugging), Continue lets the error end
  the handler and keeps the program running, End ends it. The error shows
  in Output with its line (click it to jump).
- **Watches**: add a Wren expression (`Text1.text.count`) and it is
  re-read after every event while the program runs, and at every stop in
  break mode. A mistake shows `<error>`.
- **Edit and Continue.** While a program runs, the form and its controls
  are locked, but the code is not: change a handler and the next event runs
  the new code. The running form keeps its state — what you typed into it,
  and its `_fields`. An edit applies when you pause typing, or at once with
  **Apply Code Changes**; Output says "Applied changes to Form1". If a
  handler is running (or waiting for a MsgBox), the edit waits for it to
  return. A syntax error marks the line and the old code keeps running.
  Each form's code swaps on its own: edit `Card` while the program runs and
  the next `Card` event runs it. Some edits can't reach a running program:
  adding, removing or reordering a `_field`, removing a method or changing
  its parameters, changing what the form inherits from, changing code
  outside the form's class, or changing a module. Typing
  notes that once in Output; Apply Code Changes asks **Restart** or **Keep
  Editing**.
- Closing a form's window runs its `Form_Unload`; **End** closes every
  window at once; closing the designer ends its run.

## Debugging

- **Breakpoints.** Click in the gutter left of the line numbers, or press
  **F9** on a line, to set or clear one; **Ctrl+Shift+F9** clears them all.
  They work in every form and module, before a run or while it runs, and
  they move with their line as you edit (a line inserted above moves them
  down; deleting a marked line removes its breakpoint). They last for the
  session — they are not saved in the project file. A breakpoint on a
  blank line or a comment never stops.
- **Break mode.** The program stops before the breakpoint's line: the line
  is highlighted, the status bar says **Break**, and the Locals and Call
  Stack panels open the first time. **Continue** (F5, the Start button)
  runs on. **Break** (Ctrl+Break, or the pause button) stops a running
  program at its next line — the way out of a runaway loop. If nothing is
  running (the program is waiting for an event), Output says so.
- **Stepping.** **Step Into** (F8) runs one line and stops, following a
  call into its procedure — into another form or a module too. From design
  mode it starts the program and stops at its first line. **Step**
  Over** (Shift+F8) runs the line's calls without stopping in them. **Step
  Out** (Ctrl+Shift+F8) runs to the end of the procedure and stops in its
  caller. **Run To Cursor** (Ctrl+F8) runs until the line the caret is on.
  The Visual Studio keys work as well: **F10** Step Over, **F11** Step Into
  and **Shift+F11** Step Out — unless the desktop or the browser takes them
  first (F11 is often full screen, and macOS may use F10/F11), so the F8
  keys are the ones to rely on.
- **Set Next Statement** (Ctrl+F9) moves the stopped procedure to the
  caret's line: the next line to run can be earlier (run it again) or later
  (skip what is between). It stays in the same procedure, and it can't move
  into a loop or a `{}` block you are not in. After a run-time error it
  also clears the error: fix the line (below), set it as next, Continue.
- **Locals** shows the stopped procedure's variables — `this` is the form —
  then the project's own **Globals** (not the temporary classes an edit
  while running compiles). Lists, maps and objects expand: an
  object shows its `_fields`. **Call Stack** lists the calls that led here
  (the prelude's and Wren's own code show as one `[Library code]` row);
  pick one to see its line and its variables in Locals.
- **Looking at values.** Rest the pointer on a name in the code (`title`,
  `Text1.text`, `_count`) to see its value; **Quick Watch** (Shift+F9)
  shows the expression at the caret with its fields, and **Add Watch**
  (Enter) keeps it in Watches. The Immediate window runs lines in the
  stopped procedure: `count = 0` changes its variable.
- **Evaluating runs code.** A data tip, Quick Watch, a watch or an
  Immediate line that calls a method or reads a property really calls it —
  `Text1.text` asks the form, and `list.removeAt(0)` removes an item. Code
  that never returns is stopped after a few million steps.
- **Editing in break mode.** Edit the code while stopped and it applies the
  same way it does while running: the stopped procedure goes on with the
  code it started with, and the next call runs your edit. To run the edit
  in the stopped procedure too, put the caret on the edited line and Set
  Next Statement: the procedure switches to the edited code there (its
  variables kept) and Continue runs it.
- **End** works in break mode too, and "not responding" never appears while
  the program is stopped.

## Drag and drop

Two properties turn it on: **Draggable** — the user can drag the control —
and **AllowDrop** — things can be dropped on it (the form has AllowDrop
too). A drag carries **data**: the dragged control itself, unless its
`DragStart` puts something else in `e.data`.

```wren
Fruit_DragStart(e) { e.data = Fruit.item(Fruit.listIndex) }
Basket_DragOver(e) {
  if (e.data is String) e.accept()
}
Basket_Drop(e) { Basket.addItem(e.data) }
Fruit_DragEnd(e) {
  if (e.dropped) Fruit.removeItem(Fruit.listIndex)
}
```

- A press on a Draggable control drags once it moves a few pixels, so a
  plain click stays a click. A dashed outline of the control follows the
  pointer: accent while it is over something that takes it, dim otherwise.
  Mouse events stop while it drags. (A ListBox picks the row you press, so
  the row a drag starts on is `listIndex` in DragStart.)
- Every handler gets one **DragEvent** `e`: `e.sender` (the control or form
  the event is on — so one helper can serve several controls), `e.data`,
  `e.x`/`e.y` (pixels from the sender's top-left).
- **DragStart(e)** on the dragged control: set `e.data`;
  `e.preventDefault()` does not drag after all.
- **DragOver(e)** on the target — the innermost control under the pointer
  whose AllowDrop is on, else the form if its own is. `e.state` is
  `"enter"`, `"over"` or `"leave"`. Call `e.accept()` (or
  `e.preventDefault()`, as in a browser) to take the drop; a target with a
  DragOver handler takes nothing it does not accept, and one with no
  DragOver takes whatever AllowDrop lets in.
- **Drop(e)** on the target when the button comes up over it.
- **DragEnd(e)** on the dragged control, always last: `e.dropped` says
  whether a Drop took it and `e.target` where — the place to remove what
  moved.
- A drag stays on its own form: a control on another form is not a target.

**Files from Filer.** Drag files from Filer onto an AllowDrop control or
form while the program runs and it gets **Drop(e)** with `e.paths`, the
list of their full paths (also `e.data`); `e.paths` is null for a
control's drag.

```wren
Form_Drop(e) {
  if (e.paths != null) {
    for (path in e.paths) Files.addItem(path)
  }
}
```

A file drag has no DragOver (the browser asks at once whether a place takes
files, before any code could run): AllowDrop alone decides. Files dragged
in from outside the browser are not taken (they have no path here yet).

The **Drag and Drop** sample shows all of it: two lists that trade fruit, a
note to drag around the form, and a list of dropped files.

## Timer and CommonDialog

Two Toolbox items are components: they sit on the form as a small tile at
design time and are not shown when the program runs.

- **Timer** raises `Timer1_Timer()` every `interval` milliseconds while
  `enabled`. Set either from code to start, stop or change it. If a tick's
  handler is still running (or waiting for a MsgBox), later ticks are
  dropped rather than piling up.
- **CommonDialog** shows the system dialogs as sheets on the running form:
  `showOpen()` and `showSave()` return a path (also in `fileName`; `filter`
  limits the kinds, e.g. `"image"`), `showColor()` returns a colour (also in
  `color`), `showFont()` sets `fontName`, `fontSize`, `fontBold`,
  `fontItalic` and `fontUnderline`. Each returns `null` when cancelled.

## Printing

- **Print…** (the printer toolbar button, Ctrl/⌘+P, or the title menu)
  prints, for the **Range** **Current Module** (the form in front, or the
  module whose code is in front) or the whole **Project** (every form, then
  every module's code), any of **Form Image** (the form in its window frame, as the
  designer draws it but without the grid or handles), **Code** (the form's
  code, as typed, in a monospace font that wraps at the page edge) and
  **Form As Text** (every control's position and the properties you
  changed). Each part starts on a new page; all of it is one print job.
- **Print Setup…** in the title menu picks the page: **Portrait** or
  **Landscape**, and **Normal**, **Narrow** or no margins. It applies to
  everything Wrench prints, in every window. Paper size is chosen in the
  browser's print dialog.
- Printouts are always dark on white, whatever the desktop's theme.
- From code, `Me.printForm()` prints the running form's client area as it
  looks at that moment — typed text and all.
- The **Printer** object builds a document and prints it on `endDoc()`:

  ```wren
  Printer.fontSize = 24
  Printer.fontBold = true
  Printer.print("Shopping List")
  Printer.fontBold = false
  Printer.print("Milk")
  Printer.newPage()
  Printer.print("Page %(Printer.page)")
  Printer.endDoc()
  ```

  Each `print(text)` is one line (a `\n` inside starts another; `print()` is
  a blank line) in the font set when it was printed: `fontName`, `fontSize`,
  `fontBold`, `fontItalic`, `fontUnderline` (the same fonts as the Font
  property; `"code"` is monospace). `orientation` and `margin` start from
  Print Setup. `newPage()` starts the next page, `page` is the page being
  written, `killDoc()` throws the document away. `endDoc()` with nothing
  printed does nothing. A document that is never ended is not printed when
  the program ends — Output says so.

## Keys, focus and Tab order

- A **&** in a caption makes the next letter an access key: `&Save` shows
  the S underlined, and Alt+S clicks the button. On a Label it moves the
  focus to the next control (turn **UseMnemonic** off to show `&` as
  written). `&&` is a plain `&`.
- A Button with **Default** is clicked by Enter (unless another button has
  the focus, or the caret is in a multi-line box); one with **Cancel** is
  clicked by Escape.
- **Tab Order** (the numbered-list toolbar button) shows each control's
  place in the Tab order; click the controls in the order Tab should visit
  them, then press Escape. Setting **TabIndex** in Properties renumbers the
  rest, as VB6 does. The running form starts with the focus on the first
  control that can take it.

## Where to look things up

Typing `Text1.` lists what code can use there, with a line of help, and
hovering a name in the code describes it (see Code). The Outline lists
your own classes and methods.

Every class is in Help too: the
[Wrench Object Model](help://wren:model:wrench) has a page for the form,
each control and each library class, events with their arguments. New to
Wren itself? Start with the [Wren section](help://wren) — its
[Language Guide](help://wren:guide:syntax) covers classes, methods, strings
and the rest of the language your handlers are written in.

## Drawing

A PictureBox draws what code tells it to, VB6-style:

- `cls()` clears it; `line(x1, y1, x2, y2)` and `line(…, color)` draw a
  line; `box(x, y, width, height)` an outline and `fillBox(x, y, width,
  height, color)` a filled rectangle; `circle(x, y, radius)`, `circle(…,
  color)` and `fillCircle(x, y, radius, color)`; `pset(x, y)` sets a pixel;
  `print(text)` writes at **CurrentX**, **CurrentY** and moves down a line.
- Coordinates are pixels from the PictureBox's top-left. Colours are
  `Color` values (`Color.red`, `Color.rgb(0, 128, 255)`); without one, the
  pen is **ForeColor**. **DrawWidth** is the pen's width.
- What you draw stays until `cls()`. The **Paint** event runs when the box
  first appears, when it is resized, and when code calls `refresh()` — the
  place to redraw from scratch. A Timer that calls `Picture1.refresh()`
  animates it.
- What one handler draws appears together when the handler finishes (or
  pauses in `Time.sleep`), so a repaint never flickers.
- **Picture** shows a picture file behind the drawing.
- `Now.hour`, `Now.minute`, `Now.second` (and `year`, `month`, `day`,
  `weekday`) read the local date and time.

## Make App

**Make App…** (toolbar, or the title menu) turns the project into an app of
its own: it launches from the Start menu straight into its startup form, with
no Wrench window, no debugger and its own taskbar button, and quits when its
last form closes.

- **Name** is the app's name in the Start menu (and its file name). It can't
  be the name of another app.
- **Icon** is the app's icon in the Start menu, the taskbar and Filer.
- **Show in**: **Start menu** puts it at the top level of the Start menu
  (unchecked, it is only under Start ▸ Droplets); **Desktop shortcut** puts
  an icon on the desktop.
- The app is a copy of the project as it is now, saved or not. Change the
  project and pick **Make App…** again to update the app — the button then
  says **Update**. **Uninstall** on the same sheet removes the app and its
  desktop shortcut (they go to the Trash).
- The app lives in `Library/Scripts/Droplets`, next to Scribe's droplets.
  Right-click its file, its desktop shortcut or its icon in Filer's Apps
  folder and pick **Open in Wrench** to edit the project it was made from.
- In the app, `System.print` goes nowhere, and a run-time error offers
  **End** or **Continue** (no Debug). A project that doesn't compile says why
  and doesn't open.

## Samples

Title menu ▸ **New From Template…** opens a sample as a new project:
**Hello** (a greeting), **Tip Calculator** (a total that follows what you
type), **Stopwatch** (a Timer; Enter and Escape are its Default and Cancel
buttons), **Reaction Test** (key and mouse events with arguments) and
**Countdown** (InputBox, a Timer, and a Yes/No MsgBox), **Print Demo**
(`Me.printForm()` and a two-page `Printer` document) and **Address Book**
(two forms and a module: a list, a card shown modally to add or edit a
contact, and the contacts saved in Documents so they are there next run),
**Analog Clock** (a PictureBox's Paint draws the face, a Timer refreshes
it), **Tic-Tac-Toe** (Lines draw the grid inside a PictureBox board,
nine Labels are the cells, a Shape frames the result) and **Resizable
Notes** (resize the window: a Row toolbar stretches, the anchored notes
grow, a Column keeps to the right edge, and Form_Resize reports the size),
**Drag and Drop** (drag fruit between two lists, drag a note across the
form, drop files from Filer to list their paths) and **Minesweeper** (the
board is Buttons made in code with `Button.new()`, each with its own
`onClick`; the three level buttons share one handler and are a Group).

## Panels

- The **Project Explorer**, **Toolbox**, **Outline**, **Properties**,
  **Immediate** and **Watches** toolbar buttons show or
  hide those panels (**Locals** and **Call Stack** are in View in the title
  menu, and open by themselves the first time the program stops); drag a panel's header to dock it elsewhere. **View ▸ Reset Layout**
  in the title menu restores the default arrangement. The arrangement is
  remembered across sessions.

## Files

- Make a new project from the desktop **New** menu, **New** in the title
  menu, or by launching Wrench from the Start menu.
- New projects start as drafts and keep themselves around across reloads;
  rename a draft (or pick Save from the title menu) to file it under
  `Documents/Wrench`.
- The title menu (click the filename in the title bar) is Wrench's only
  menu: New, Open, Save, rename, recent files, Revert, Debug, Format, View,
  Options, Print… and Print Setup…. Edits save automatically.

## Working together (YoreLink)

Pick **YoreLink…** in the title menu to share the project. Wrench copies
it into a shared session and shows the invite in a small sheet: **Copy
link** puts a `wrench:join?…` link on the clipboard for whoever you want
to work with, and the **YoreLink** chip in the status bar opens the sheet
again (it lists who is here). **Stop YoreLink** in the title menu, **Stop
collab** in the sheet, or closing the window ends the session.

Opening an invite gives the other person a Wrench window of their own with
the whole project in it. It is read only until your copy of Wrench is
found and checked (the line above the designer says so); if you go away it
turns read only again. Their window has no file: your copy is the one that
is saved.

- **Everything is shared:** forms, controls, their properties, z-order and
  nesting, modules, Project Properties and all the code. A Code tab shows
  the other person's caret in their colour.
- **Only finished changes are shared.** A control is sent when you let go
  of it, a property when you commit it — not while you drag or scrub.
- **Undo is your own.** Undo, Redo and the History panel take back only
  your steps and your typing, never the other person's. Revert is off
  while you share (it would replace their work too).
- **Each person runs their own copy.** Start (F5) runs the project as it
  is on your screen, in your window, with your breakpoints. Code the other
  person changes does not reach your running program until you apply it
  (Apply Code Changes); your own edits apply as usual.
- **When two people change the same thing at once:**
  - *Different properties of one control* both stick.
  - *The same property* — one value wins, the same one on both screens.
  - *Two renames of one control* — one name wins, and its handlers
    (`Cancel_Click`) come out clean.
  - *A container deleted while someone adds to it* — the delete wins; a
    control the other person put in it lands on the form where it was.
  - *Two new controls taking the same name* — the host keeps one and
    renames the other (`Button2`).
  - *Typing in the same procedure* — both people's typing is kept, letter
    by letter. Check the result: the live compile check marks anything
    that no longer makes sense.
