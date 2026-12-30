# Wrench

A Visual Basic–style form designer. Draw forms, drop controls on them, write
modules of code, and save the whole project as one `.wrench` file.

## The designer

- The **Toolbox** (left) is a grid of icons: the pointer and every control
  you can place (hover one for its name). Pick a control, then **click** on
  the form to drop it at its default size, or **drag** to draw it the size
  you want. You can also drag a control icon straight onto the form.
  **Double-click** a control's icon to keep it picked, so you can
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
  is free, and takes the next number otherwise (`button1` → `button2`); a
  paste that would land exactly on its original is nudged down and right.
- **Bring to Front** (`Ctrl/⌘-J`) and **Send to Back** (`Ctrl/⌘-K`) change
  which controls draw on top.
- **Right-click** a control (or the form) for Cut, Copy, Paste, Duplicate,
  Delete, Bring to Front, Send to Back, the Format commands and Properties.
- The status bar reads out the selection's name and geometry
  (`button1 — 40, 60 × 100 × 30`) or the form's size.

### Containers

A **Frame** or **Box** holds the controls drawn inside it, as a
Frame did in VB6. Containers can hold other containers.

- **Draw into** a container: pick a control and draw (or click) inside it.
- **Drag into or out of** one: drop a control over a container to put it
  inside (the container is outlined while you hover), or drag it out onto
  the form. It keeps its place on screen.
- A control inside a container is positioned from the container's top-left
  corner: its **Left** and **Top** count from there, as in VB6. It moves,
  hides and is clipped with the container, and at run time a disabled
  container makes everything inside it unusable.
- The Radios in one container are one set; each container (and the form
  itself) has its own.
- **Copy**, **Cut**, **Duplicate** and **Delete** take a container's
  contents with it. **Paste** with a container selected puts the copies
  inside it; with nothing selected they land on the form.
- **Bring to Front** and **Send to Back** restack a control among the
  others in its own container. The Format commands work on controls that
  share a container, and **Center in Window** centres them in it.
- A marquee drawn on the form selects the form's own controls; click to
  select one inside a container.

### Rows and columns

A **Row** lays the controls inside it out from left to right, a **Column**
from top to bottom — you do not place them, the box does. Rows and columns
can hold other rows, columns and containers.

- Draw a control into a Row or Box, or drag one in: a line shows where
  it will go among the others. Drag within the box to change the order;
  drag out to place it on the form again.
- The box's **Spacing** is the gap between its controls, **Padding** the
  space inside its edges; **Justify** packs them at the start, centre or end
  (or spreads them out), and **Align** places them across the box (start,
  centre, end, stretched, or on one text baseline).
- **Left** and **Top** are read-only there: the box places the control.
- The box is invisible when the program runs unless **Bordered** gives it
  a border; the designer outlines it with a dashed line.

### Sizing: Fixed, Hug and Fill

Every control's width and height are each sized one of three ways (Figma's
auto layout resizing). In **Properties**, **Width** and **Height** each show
a number with the mode beside it:

- **Fixed** — the number you give it.
- **Hug** — the size of its content: a Label or Button as big as its
  caption (VB's AutoSize), a Row or Box as big as the controls in it,
  a Frame or Box as big as what is placed in it (plus the margin
  its first control keeps). The number shows the laid-out size, dimmed.
- **Fill** — its container's space. In a Row, a control that fills its
  width shares the Row's free width with the other Fill controls, and one
  that fills its height stretches across the Row; a Column is the same on
  the other axis. Placed on the form (or in a Frame or Box), Fill
  stretches it with its container, keeping the margins it was drawn with.

On the canvas:

- Dragging a resize handle makes that axis **Fixed** (an edge handle one
  axis, a corner both).
- **Double-clicking** a resize handle makes that axis **Hug** its content.
- A selected control shows its size under it — a number when Fixed, *Hug*
  or *Fill* otherwise — and a selected Row or Box shows the modes of the
  controls inside it.

Every change is one step in History (*Width → Fill*, *Resize input1*,
*Size → Hug: label1*). From code: `label1.widthSizing("hug")`,
`listBox1.heightSizing("fill")`.

A Fill control inside a container that Hugs the same axis has no space to
fill, so it Hugs too. Across a Row or Column that Hugs, it is as large as
the largest control beside it: a bar down the side of a card, say.

A list with a row template can Hug as well: it is then as tall as its rows
and does not scroll.

### Anchors

A control placed on the form, a Frame or a Box has an **Anchor**:
the edge of its container it follows on each axis when that container
changes size. The default is Top, Left — it stays put.

- Right (or Bottom) keeps it that far from the right (or bottom) edge.
- None on an axis keeps its place relative to the middle.
- Anchor never stretches a control — to stretch with the container, set
  that axis to **Fill** (it then follows both edges). There is one way to
  stretch, not two.
- Drag the form's resize handle in the designer to see the anchored
  controls move with it; letting go keeps the result (one undo step).
  Resizing a Frame or Box does the same for what is inside.
- At run time, resizing a sizable form's window moves them live, and the
  form's **Resize** handler runs (also when the form first shows, and when
  code sets `this.width` / `this.height`).

### Text alignment

A Label's text has **Alignment** (left, centre, right, or justified to both
edges) and **Vertical Alignment** (top, middle or bottom of the label). A
Button, Checkbox and Radio have Vertical Alignment too (they start in the
middle; a Label at the top). Properties shows both as icon pickers. A
TextArea always starts at the top and scrolls.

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
  rules as **(Name)** in Properties: a refused name says why, and every
  reference in code follows — `names.items(…)` in its form, and
  `Windows.Book.names` in other forms and modules (see **Rename Symbol** under
  Code). Its event handlers keep their names: a handler is a method like any
  other, wired to the control in **Events**.
- Controls inside a Frame or Box are listed under it (open or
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
- **Background** and **Foreground** start as **Theme**, which follows the
  desktop's light and dark palettes. Open the colour picker to choose a theme
  swatch such as **Accent**, then set its **Opacity** slider (80% gives
  `accent@0.8`). Press **Done** to apply both choices together. You can also
  pick a fixed colour; press **Theme** on the property row to return to the
  control's default.
- Right-click an editable property and choose **Add Mobile Override** to put a
  **Mobile** value directly below its desktop value. The new value starts as a
  copy of the desktop value; edit either row independently. Right-click either
  row and choose **Remove Mobile Override** to inherit the desktop value again.
  The project stores only the mobile values you add, and a running form uses
  them when the desktop is in mobile mode. Names, events and bound values are
  shared between layouts.
- In the designer toolbar, choose **Layout: Desktop → Mobile** to see the
  mobile form size and overrides. Select a control and edit its **Mobile**
  rows in Properties. The mobile canvas is a preview; dragging and resizing
  there do not change the desktop layout.
- Give a control a look for when it is hovered, pressed, selected or focused:
  right-click it on the canvas and check a look under **State Looks**. The
  look gets its own **Hover**, **Pressed**, **Selected** or **Focused** section
  in Properties. Rows you have not changed are dimmed, which means they follow
  the control's normal look; set a row to change it only in that state. Choose
  **State** in the designer toolbar to see the look on the canvas, as if the
  selected controls were in that state; choose **Normal** to go back. Styles
  your code sets on the control later (`.hover`, `.selectedStyle`, and so on)
  merge over the looks you designed here. Uncheck the look in **State Looks**,
  or right-click one of its rows and choose **Remove … Look**, to take it away.
- **Font** sets the face, size, bold, italic and underline together: press
  the button at the end of the row. **Picture** (Image)
  takes a file path — type one, or press the button beside it to browse.
  These pop-ups show your change as you make it; **OK** keeps it and
  **Cancel** or `Escape` puts it back.
- Checking a Radio clears the others in its container (the form, or the
  Frame or Box it sits in).
- A Button's **Default** is pressed by Enter anywhere on the form (unless
  another button or a multi-line box has the focus), and its **Cancel** by
  Escape; one Button on a form has each. From code:
  `okButton.defaultButton = true`, `cancelButton1.cancelButton = true`.
- An `&` in a Button's, Checkbox's, Radio's or Text's text marks its
  **access key**: `&Save` shows *S* underlined, and Alt+S presses it. A
  Label's access key focuses the control its code names with
  `nameLabel.labelFor(nameText)` (in the form's Load); turn its
  **Use Mnemonic** off (`nameLabel.useMnemonic = false`) to show the `&` as
  written. `&&` is a plain `&`.
- A Label's **Format** reads its text as **Plain** (as written) or
  **Markdown**: `Saved **report.txt**` shows *report.txt* in bold, and
  `*italic*`, `` `code` `` and links work too. A Markdown label has no
  access key. Text your code sets is read the same way
  (`label1.text = "Hello, **%(name)**!"` on a Markdown label), and reads
  back as it was set; runs your code builds
  (`StyledText.markdown(...)`, with `import "gui/styled-text" for
  StyledText`) show as they are on either.
- A control's (or command's) name starts with a lowercase letter and uses
  letters, digits and underscores. It belongs to its form: it must be unique
  on that form, and can't be one of the form's own members (`text`, `show`)
  or a method your code declares on the form. Another form may use the same
  name. Wrench says why when it refuses one.
- **Group** puts the control in a named set that code gets back as a list:
  `this.group("digits")` (see [Shared handlers and groups](#shared-handlers-and-groups)).
- Under the properties, **Events** lists the control's events — or, with
  nothing selected, the form's own (Load, Unload, Resize, Click, KeyDown …).
  Each says which method it runs: **(none)** runs nothing, any method of the
  form can be picked, and **New handler…** asks for a name, writes the method
  taking the event — `addContact(e as PressSample(of Button))` — and opens
  it. This is the only thing that makes a method a handler: its name means
  nothing. Select several controls — of any types — and pick once to give
  them all the same handler.

## Undo

Every change — placing, moving, resizing, deleting, or setting a property —
is one step. Use **Undo**/**Redo** in the title palette, or `Ctrl/⌘-Z` and
`Ctrl-Y` / `⌘-Shift-Z`. Keys you type into a property field
stay in that field: `Delete`, `Ctrl/⌘-A` and undo never reach the form while
you are editing text. **Revert to ▸** in the title palette goes back to an
earlier saved version, as one undoable step.

**History** in the title palette opens the
History panel next to Properties. Every step has a name — "Add button1",
"Move 3 controls", "Caption → OK", "Rename button1 → OK", "Align Lefts" —
and clicking one jumps there; saved versions are listed above them. The
panel follows the tab in front: a Code tab shows its typing steps, a
designer its form's steps (each form keeps its own history). A rename
(Rename Symbol, or a control's (Name)) is a step in every file it touched,
and undoing it in any one of them undoes all of them.

## Format

The Design tab's toolbar groups these behind **Order▾**, **Align▾**, **Make
Same Size▾**, **Spacing▾** and **Center in Window▾** (a button with a small
arrow opens a menu), with **Lock Controls** beside them; the right-click menu
and **Format** in the title palette have them too. They arrange the selection. Alignment and Make Same Size follow the
**first** control you selected.

- **Align** lefts, centers, rights, tops, middles or bottoms, or snap the
  selection's corners **to the grid**.
- **Make Same Size**: width, height or both; **Size to Grid** rounds sizes
  to the grid.
- **Horizontal / Vertical Spacing**: make the gaps equal (three or more
  controls), increase or decrease them by one grid step, or remove them.
- **Center in Window**, horizontally or vertically, as a group.
- **Lock Controls** stops the mouse, the arrow keys and Format from moving
  or resizing anything on the form (the Properties panel still works). It is
  saved with the project.

## Options

**Options…** (in the title palette) sets the grid size,
whether its dots are shown, whether controls snap to it, and whether the New
Project dialog opens at startup; **Reset Layout** puts the panels back.
Options apply to every Wrench window.

## Controls

Every control is a toolkit widget — the same `Button`, `Text` or `ListView`
a program builds in code (`import "gui/toolkit" for Button`) and every
desktop app is made of. What the Properties window sets is what code
reads and writes.

- **Text** — static text, plain or Markdown (`text1`, `text2`, …).
- **Input** — a one-line text field; Placeholder, Password, Read Only,
  MaxLength and Alignment (`input1`, …).
- **TextArea** — text over several lines, scrolling (`textArea1`, …).
  Typing a name after its **Completion Trigger** (`@`) offers the
  **Completions**.
- **Segmented** — one of a few choices, as buttons, tabs or icons
  (**Variant**; `segmented1`, …). **Segment Badges** puts a count on a tab,
  **End Icons** moves the last ones to the far end as glyphs, and **Compact
  Tabs** fits more in a small window.
- **Canvas** — a surface code paints a frame at a time, and animates
  (`canvas1`, …). See *Drawing* below.
- **Frame** — a titled frame that holds related controls (`frame1`, …);
  **Look** makes it a group box (the title in the border), a tinted panel,
  a settings section or a plain group.
- **Button** — a push button (`button1`, `button2`, …).
- **Checkbox** — an on/off option (`checkbox1`, …).
- **Radio** — one of a set of choices (VB's OptionButton; `radio1`, …).
  The Radios in one container are one set.
- **Select** — a drop-down list (`select1`, …): its **Items** bound to a
  list, as a ListView's are (see Select below).
- **ListView** — a list to pick one of (`listView1`, …): its **Items**
  bound to a list (see ListView below).
- **Slider** — a thumb between Min and Max with a Value (VB's scroll bars;
  `slider1`, …). **Orientation** stands it up: Min is then at the bottom
  and Max at the top, like a volume fader, and the Up and Right arrow keys
  raise the value either way.
- **Image** — a picture from a file (`image1`, …); **Fit** says how it fills
  the control. The designer loads nothing from the web: a picture, film, sound
  or page at a web address stays empty there until the program runs.
- **Progress** — a bar from Min to Max (`progress1`, …).
- **FolderList** — the folders from `/` down to **Folder**, and the folders
  inside it (VB's DirListBox; `folderList1`, …). Double-click a folder to
  open it: **Folder** changes and **Change** runs.
- **FileList** — the files in **Folder** that match **Pattern**
  (`*.txt;*.md`; `*.*` is everything), by name (VB's FileListBox;
  `fileList1`, …). `value` is the picked file's name (`null` when none). A
  classic pair: wire the FolderList's **Change** to
  `folderPicked(e as FolderListChangeEvent) { fileList1.folder = e.folder }`.
- **Shape** — a rectangle, square, oval, circle, rounded rectangle or
  rounded square, or a line across its rectangle (horizontal, vertical, or
  either diagonal) (**Figure**), with Fill Color, Stroke Color and Stroke
  Width (`shape1`, …).
- **Row** and **Column** — boxes that lay their controls out in a line (see
  *Rows and columns*; `row1`, `column1`, …).

A Shape only draws: it has no events and never takes the focus.

Controls are named automatically, starting with a lowercase letter: a
control is a member of its form, so the form's code reaches it as
`button1`. Its handlers are whatever methods its **Events** name.

## Toolbar

On a form, a **Toolbar** places its child controls in a horizontal row. To
make an icon button, place a **Button** in it, set **Look** to **Tool**, and
enter a glyph name such as `play`, `plus`, or `delete` in the Button's **Icon**
property. Set **Text** to empty for an icon-only button and give it a
**Tooltip**. The icon is stored with the form, so no Load handler is needed.

Wrench has no menu bar: the command palette (click the window's title, or
press ⌘/Ctrl+Shift+P) holds every command — New…, Undo/Redo/History,
Start/End/Restart, Add Window/Module, Make App…, **Edit**, **Code**, **Debug**,
**Format** and **View** submenus, Options…, Print…, YoreLink and **Wrench
Help** — with each command's key. Hover a toolbar button for its name and
key; a button with a small arrow in its corner opens a menu.

A form you design can have a toolbar of its own, made of its commands
instead of controls: see **Commands and the toolbar** below.

- **The main toolbar** has only what applies to the whole project:
  **Start** (F5; **Continue** in break mode), **End** (Restart,
  Shift+F5, is in the title palette) and **Project Preferences**. Beside them a
  small line says what the program is doing: nothing in design,
  **Running**, or **Paused at Form1:12** — click that to go to the line.
  The debugger's **Break**, **Step Into** (F8), **Step Over** (Shift+F8)
  and **Step Out** (Ctrl+Shift+F8) follow, dimmed when they do nothing
  (Step Into and Step Over in design start the program stopped at its
  first line), then **Apply Code Changes**, available while code edits
  have not reached the running program yet. **Make App** follows; the Project panel's **Add** menu holds
  Form, Module, UserControl, Record and Resource.
- **The search field** at the right end of the main toolbar goes anywhere:
  click it or start typing to search the project's symbols (the same list
  as `Ctrl+T`). Type **`>`** first to search every command instead — the
  palette's, its submenus' and a few that are only keys, each with its
  key — and `Enter` runs the one you picked. **⌘/Ctrl+Shift+P** opens it
  straight on the commands.
- **A Design tab** has its own toolbar: **Tab Order**, **Show Bindings**, **View Code** (F7),
  **Order▾**, **Align▾**, **Make Same Size▾**, **Spacing▾**, **Center in
  Form▾** and **Lock Controls**. Cut, Copy, Paste, Duplicate and Delete are on
  the right-click menu (with Order, the Format menus, Tab Order and View
  Code) and their keys.
- **A Code tab** has its own toolbar: the object and procedure lists, **View
  Object** (Shift+F7), **Toggle Breakpoint** (F9), **Quick Watch**
  (Shift+F9, in break mode), **Last Position** (Ctrl+Shift+F2), **Go to
  Definition** (F12), **Collapse All**,
  **Expand All**, **Add Procedure…**, **Insert File…** and **Bookmarks▾**.
  Find is Ctrl/⌘+F (or the right-click menu).
- A toolbar too narrow for its buttons moves the last ones into a **»**
  menu. On the main toolbar the search field shrinks first and stays put.
  Right-click the main toolbar to hide it or customize what it holds.

## Code

Each form has one Wren text, shown in the **Form1 [Code]** tab:

```wren
import "gui/toolkit" for Window
import "system/dialog" for Dialog
import "gui/toolkit" for PressSample, Button

class Form1 is Window {
  helloButtonClick(e as PressSample(of Button)) {
    greeting.text = "Hello, " + nameText.value
    Dialog.alert("Hello!")
  }
}
```

The project file wires `helloButton`'s **Click** to `helloButtonClick`
(its **Events** row). That wiring is what makes it run; the method could be
called anything.

- **Double-click** a control (or the form) to jump to its default event's
  handler. When nothing is wired to that event yet, Wrench wires it to a new
  method named for the control and the event (`helloButtonClick`,
  `formLoad`) and writes it — one undo step. The name is only a
  suggestion: rename the method later and its wiring follows.
- **Every event is one value**, and a handler Wrench writes says which:
  `nameKeyDown(e as KeySample(of Input))`. So `e.` completes, and hover
  shows what `e` is. (The annotation is for you and the editor; the program
  runs the same without it.) A handler may also take no parameter at all.
  A control's event is the value its
  widget reports, the same one an `on<Event>` block gets: a Click is a
  **PressSample** (`e.x`/`e.y`, `e.clickCount`, `e.shift` …), a key a
  **KeySample** — `e.kind` (`"down"`, `"up"`), `e.key` (`"Enter"`, `"a"`,
  `"ArrowUp"`), `e.repeat`, and `e.shift`, `e.ctrl`, `e.alt`, `e.meta` as
  true/false — and a mouse button or move a **MouseSample**: `e.button`
  (`"left"`, `"right"`, `"middle"`), `e.buttons` (the ones held down),
  `e.x`/`e.y` in pixels from the control's corner, and the same four
  modifiers. A value change carries the new value: an Input's **Input**
  has `e.value`; on a ListView's **Change** read the list's
  `selectedItem` for the picked item (its `e.value` is the row's internal
  key); a Checkbox's `e.checked`. The form's own events are the same values its window
  reports — a KeySample, a MouseSample, a PressSample for a Click, a
  **WidgetResizeEvent** for Resize; its **Load** is a **WindowLoadEvent**,
  whose `e.arg` is what showDialog(arg) was given. Every event's
  **`e.source`** is the object it happened to — the control or the form (a
  command's event has **`e.command`** instead) — so one handler can serve several. The form hears every key
  pressed in its window (its **KeyDown**), whichever control has the focus.
- **`e.preventDefault()`** stops what the event would do next: in a KeyDown,
  the key's own effect (an Input does not get the character, a Button does
  not click, Enter does not press the Default button) — so a handler of the
  form's KeyDown can take Ctrl+S for itself:

  ```wren
  import "gui/toolkit" for KeySample

  formKeyDown(e as KeySample) {
    if (e.ctrl && e.key == "s") {
      e.preventDefault()
      save_()
    }
  }
  ```

  In a KeyDown, `e.preventDefault()` counts until the handler first waits (a dialog, a sleep, a download), as with `await` in TypeScript; call it before waiting.
  `e.consume()` also prevents a held key's default and commands, but cannot undo delivery to handlers that already ran.
- Controls also have `Focus`/`Blur`, `MouseMove`/`MouseUp`/`KeyUp` and
  `DoubleClick`; a ListView and a FileList have `ItemDoubleClick`, for a
  double-click on an option. A container's key, mouse and focus events also
  include events from controls inside it.
- **Events come from the user.** Setting a property from code raises
  nothing: `input1.value = "x"` does not run the Input's handler, and
  `listBox1.selectedIndex = 2` does not run its Change handler. Code that
  fills a form never trips its own handlers; if it should do what a handler
  does, put that in a method both call.
- The two dropdowns above the code are **Object** and **Procedure**. They
  follow the caret; choosing an event jumps to the method wired to it
  (wiring and writing one when there is none). Each event shows its method,
  marked when it is written. **(General)** lists every other method.
- The code shows with a rule above each procedure. Every class and method
  **folds**: click the arrow beside its first line (or Ctrl+Shift+[ and
  Ctrl+Shift+], ⌘+Option+[ and ] on a Mac) to hide its body and show `{…}`. **Collapse All** folds every method,
  leaving the list of them readable; **Expand All** opens everything again.
- **Hover** over a name to see what it is: one of your own methods shows how
  it is called, the `//` comment lines above it and where it is declared;
  a control, `this`, a Wrench class or a library call shows its description,
  with **Open in Help**, which opens that class's page — a Wrench class, a
  Desktop Library class like `Files` or `Clipboard`, or an app's class like
  `Calc` (the App Classes page). While the program is
  stopped, a hover shows the value instead (see Debugging).
- **Go to Definition** (F12, or right-click a name) jumps to one of your own
  methods or classes — `refresh_()`, `this.total`, `Contacts.load()` in a
  module, `Windows.Card`. It opens that file's Code tab. **Last Position**
  (Ctrl+Shift+F2, the Code toolbar's back arrow, or the right-click menu) jumps
  back to where you came from, across files, declarations and controls. The
  right-click menu also has **Open in Help**, **Toggle Breakpoint** and
  **Toggle Bookmark**.
- **Signature help**: typing `(` or `,` in a call shows how it is called
  above the line — every way it can be called (Wren tells methods apart by
  how many arguments they take, so `face.line(x1, y1, x2, y2)` and
  `face.line(x1, y1, x2, y2, color)` are both listed), the one your
  arguments so far match at full strength, and the argument you are typing
  underlined. Your own methods show their parameter names; Desktop Library
  and Wrench calls show their types and what they return
  (`Timers.every(ms as Num, fn as Fn()) as Timer`). It follows the caret,
  and goes away when you type `)`, leave the call, or press `Escape`.
- **Highlights**: rest the caret on a name and every other place it is
  used in the file is tinted — a variable, a field, a method, a control.
  Where it is declared is outlined; where it is assigned is tinted deeper.
- Wrench works out what a value is from how it was made, so a hover,
  completion or Go to Definition keeps going along a chain: a `for` loop's
  variable is the kind of thing in what it loops over (`for (c in
  controls)` makes `c` a Widget), a block's parameter is what the call
  hands it (`list.map {|x| … }`), a subscript is the list's element
  (`this.controls[0].` completes a Widget's members), a property reads as
  its value (`nameText.value.` completes a String's) while a call to its
  setter gives the control back (`label1.text("Hi").` completes the
  Label's), a list you add
  `Card.new(…)` to is a list of Cards, and a method that ends
  `return Bill.new()` gives a Bill.
- **Find All References** (`Shift+F12`, or right-click a name) lists every
  place a method, property, control, class, field or variable is used, in
  every form and module, in the **References** panel: grouped by file, with
  the declaration flagged. Click a row to show it; `Enter` or a double-click goes there. It
  finds what the name *means*, not the word: Card's `nameText` and another
  form's `nameText` are different controls, and a local `count` is not a
  `count` property.
- **Rename Symbol** (`F2`, or right-click a name) opens a small prompt under
  the name. Type the new name: it is checked as you type (a legal Wren name,
  not taken where it would collide, a control's name unique on its form)
  and a preview lists every line it will change, in every file. `Enter`
  renames, `Escape` leaves it. A control renamed here renames in the
  designer too (its handlers keep their names: the wiring is the
  control's); a form or module renamed here renames the form or module. A
  handler is a method: rename it like any other, and the **Events** rows
  wired to it follow. Renaming anything is **one** undo step — undo it from
  any tab and every file, and the designer, goes back. Wren core, Desktop
  Library and Wrench object-model names (`text`, `count`, `showDialog`)
  can't be renamed. A call on a
  value whose class Wrench can't tell (`list[0].refresh_()`) is renamed when
  only one of your classes has that method, and left alone — and listed in
  the preview — when another class answers it too.
- The **References** panel keeps up: edit, undo or redo and its rows move
  with the lines they name; if what it listed is gone (renamed, undone), it
  says so. In a Wren or Desktop Library class's page (F12 on `Timers`),
  `Shift+F12` on a member's line lists where your code uses it, and `F2`
  says why it can't be renamed.
- If an undo of a rename can't restore a file because you have edited that
  file since, Wrench leaves your edit and says which file it left.
- **Add Procedure** (the + button) adds a method, getter, setter or static
  method to the form's class.
- **Problems** are marked as you type: a squiggle under the words, a mark in
  the gutter, and the message when you rest the pointer on either. Errors are
  what fails when the line runs; warnings are what never runs at all. Wrench
  marks:
  - a member a control or class does not have (`button1.txet`,
    `Dialog.opnFile`), with **Did you mean** the nearest name (`text`);
  - a name inside the form's code that nothing declares — a misspelt control,
    or one renamed since (`nameTxt.text`);
  - a call with the wrong number of arguments (`Timers.every(1000)`), a
    property called like a method (`"abc".count()`), a method used without
    its parentheses (`list.clear`), and a read-only property assigned;
  - a `var` nothing uses;
  - an event wired to a method the form's class does not declare (a
    handler deleted or renamed by hand since): the event would run nothing
    (**missing-handler**);
  - a wired method its event can't call: one that takes more than one
    parameter, or whose parameter is annotated with a class the event's
    value is not (`e as KeySample` on a Click) (**handler-mismatch**);
  - a method named like one of the form's controls: the control hides it;
  - a desktop class used where nothing imports it (fix: **Add import**),
    and an `import` of a module that does not exist (the project's own
    modules need no import — their classes are visible everywhere);
  - and the compiler's own errors, at the word they point to.

  Wrench only reports what it is sure of: when it can't tell what a value is
  (a variable assigned twice, a list's item, a parameter) it says nothing.
  The status bar counts the program's problems (`2 errors, 1 warning`);
  click the count for the **Problems** panel, which lists every file's —
  click a row to show it, `Enter` or a double-click to go there.
  `Alt+F8` goes to the next problem in the file and `Alt+Shift+F8` to the
  previous (the palette's **Code** submenu has both, and **Problems**).
- **Quick fixes**: a lightbulb in the gutter marks a problem Wrench can fix.
  Click it, press `Ctrl+.` (`⌘.` on a Mac), or right-click and choose
  **Quick Fix / Refactor…**; each fix is one undo step. Wrench can change a
  misspelt name to the one it meant, take the parentheses off a property
  (`"abc".count()`) or put them on a method (`list.clear`), add the
  arguments a call is missing (named after its parameters, for you to fill
  in), remove a `var` nothing uses (a call's value stays, as a statement),
  rename a method a control hides, write a missing handler (**Write
  `helloButtonClick(e as PressSample(of Button))`**, with the imports its
  type needs), and change a mismatched parameter's annotation to the
  event's class.
- **Refactorings** at the caret, from the same menu: **Extract Method**
  (select whole lines or one expression: they become a new method on the
  form, what they read from the method becomes its parameters, and the
  Rename prompt opens on its name — Wrench refuses code with a `return`, a
  `break` out of it, or one that assigns a variable declared outside it),
  **Generate Event Handler** on a control's name (or the form's own events
  on the form's class name) — it lists the events: one with nothing wired
  shows as `Click…` and wires it to a new method and writes it; one wired
  to a method not written yet writes that method — and **Add Import** on
  `Random` or `Meta`.
- **Format Document** (`Shift+Alt+F`) re-indents the file two spaces a
  level and tidies the spaces within lines — it never moves a line break,
  so it can't change what the code does; **Format Selection** does the
  selected lines. Tools ▸ **Options** ▸ **Format code on save** formats
  every open Code tab when you press `Ctrl+S` (Wrench also saves as you
  go; `Ctrl+S` saves now).
- **Go to Symbol in Project** (`Ctrl+T`, from anywhere in Wrench) lists every
  form, module, class, method, field, variable and control; type part of a
  name (the letters in order: `nti` finds `nameTextInput`) and `Enter`
  goes there — a control is selected in its form's designer. **Go to Symbol
  in File** (`Ctrl+Shift+O`) lists this file's. The browser keeps `Ctrl+T`
  for a new tab unless Yore runs as an installed app; the palette's
  **Code** submenu has both, and the toolbar's search field is the same
  list.
- Controls are objects named after them: `input1.value`,
  `checkbox1.checked`, `slider1.value`. Every row in the Properties window
  is a property code reads and writes, under the same name: **`text`** is
  what a Button, Label, Checkbox or Radio shows, **`value`** what an Input
  or TextArea holds, **`title`** a Frame's caption (and `this.title` the
  form's title). **`font`** is a [Font](help://ref:std/font:Font) value:
  `title.font = title.font.withSize(24).withBold(true)`; **`background`**
  and **`foreground`** are Colors. **`tag`** holds any value you like (a
  Map, a number, an object). `this` is the running form, a
  [Window](help://ref:gui/toolkit:Window) (`this.title = "Hi"`, `this.close()`).
- A property's setter is also a method that returns the control, so settings
  chain: `label1.text("Done").tooltip("Finished at %(time)")`.
- Methods: `input1.focus()`, `button1.move(left, top)` (or with width and
  height), `button1.bringToFront()` and `sendToBack()`.
- **Items.** A ListView shows its **Items**: bind the row to a list or a
  cell holding one (`Items ← names`, with `names` a tray Signal), and the
  list follows the cell. In code, `listView1.items(["a", "b"])` (or
  `items(names)`) fills it the same way; a new list in the cell is a
  change, so set `names.value = names.value + ["c"]` rather than adding to
  the list in place. `selectedItem` is the picked item and `selectedIndex`
  its place — both **`null`** when nothing is picked. A pick made in code
  (`listView1.selectedIndex = 1`) is a pick too: a **Selected** row bound
  to a cell follows it, though only the user's raise SelectionChange.
- **A Select** is filled the same way: `select1.items(["Small", "Medium"])`,
  with `selectedItem` and `selectedIndex` as a ListView's.
- [Help's API Reference](help://ref:gui/toolkit) has every control's page:
  every property, method and event, with examples.
- **The desktop library is imported.** Each desktop class comes from the
  module named after its TypeScript source, and a file that uses one says
  so at its top: `import "system/dialog" for Dialog`, `import "std/timers" for Timers`,
  `import "system/files" for Files`,
  `import "std/time" for Date`, `import "std/font" for Font`. Code that names a
  class nothing imports is marked, with **Add import** as its fix; picking
  such a class from the completion list adds the import for you.
- **Dialogs** are the desktop's [Dialog](help://ref:system/dialog), shown
  as sheets on the running form: `Dialog.alert(text)`, `Dialog.confirm(text)`
  (true/false), `Dialog.prompt(text, {"defaultValue": "…"})` (a String, or
  `null`), `Dialog.show(text, {"buttons": ["Save", "Don't Save", "Cancel"],
  "icon": "question"})` (the label of the button picked), `Dialog.pickColor()`
  and `Dialog.pickFont(font)`; `Dialog.openFile()` and
  `Dialog.saveFile({"name": "Bill.json"})` choose files. The handler waits for the answer.
- **Timers** are code, not controls: `Timers.every(1000) { tick() }` runs a
  block every second, `Timers.after(500) { … }` once. Each returns a
  [Timer](help://ref:std/timers:Timer) — keep it to pause
  (`enabled = false`), change `interval` or `cancel()`; `Timer.new({"interval":
  1000})` makes one without a block, and `onTick` gives it one. A tick runs like an
  event; a tick that comes while the last one has not run yet is dropped. A timer stops when the form whose code made it
  closes, and every timer stops when the program ends.
- `Date.now()` is the local date and time (`now.hour`, `now.minute`,
  `now.second`, `year`, `month`, `day`, `weekday`); read it once so the parts
  agree.
- `Program.title()` and `Program.path()` name the project and
  `Program.end()` ends the program at once (`import "system/program" for
  Program`); `Audio.beep()` beeps (`system/audio`); `Screen.width()` and
  `Screen.height()` are the desktop's size (`system/screen`).
- **Colours** are `Color` values: `import "std/color" for Color`, then
  `Color.accent` (a theme colour — it follows the desktop's accent and light
  or dark mode), `Color.red`, `Color.rgb(255, 128, 0)`, `Color.hex("#336699")`
  or `Color.adaptive("#336699", "#88aadd")` (a different colour in dark
  mode). `null` is the control's own default (the theme's).
- **Calling a handler** from code is an ordinary call, like any method's:
  `startButtonClick(e)`. But a handler expects its event, so to share work
  between a handler and other code, put it in a private method both call
  (`edit_()`).
- Typing `input1.` lists that control's properties and methods, with a line
  of help beside the one highlighted; `this.` lists the form's and your own
  methods. Mistakes are marked as you type.
- **Bookmarks**: the bookmark buttons above the code toggle one on the
  caret's line, jump to the next or previous (wrapping around), and clear
  them all. They follow the text as you edit.

### Types

Write what a name holds after `as` — a parameter, a method's result, a
`var`, a field — and Wrench uses it: completion knows what follows a `.`,
hover says what a name is, and a value given where it doesn't fit is
marked. The program runs the same with or without the annotations.

```wren
import "gui/toolkit" for Window
import "gui/toolkit" for PressSample, Button

record Contact { name as String, phone as String or Null }

class Form1 is Window {
  _contacts as List(of Contact)

  addButtonClick(e as PressSample(of Button)) {
    var c as Contact = {"name": nameText.value, "phone": null}
    _contacts.add(c)
  }
  find(name as String) as Contact or Null {
    for (c in _contacts) if (c["name"] == name) return c
    return null
  }
}
```

- **Code ▸ Type Checking** sets how strict the project is: **Standard**
  (mismatches are warnings), **Strict** (they are errors, and a parameter,
  field or result with no type is marked too) or **Off**. The choice is
  saved in the project.
- A **record** names the keys of a Map (`c["nmae"]` is marked as a
  misspelling of `"name"`), and an option map the desktop takes has a name
  you can write the same way (`opts as MessageBoxOptions`).
- After `if (c == null) return`, `c` is no longer `or Null`.
- The language guide's [Types](help://wren:guide:types) page has the whole
  notation: `or`, `List(of T)`, `Fn(T) as U`, literals, generic classes and
  methods.

### Shared handlers and groups

One method can handle the events of many controls — a keypad's buttons, a
board's squares. Pick it in the **Events** rows of Properties (select the
controls together and pick once). It gets the event like any handler, and
`e.source` is the control it happened to:

```wren
import "gui/toolkit" for PressSample, Button

digitClick(e as PressSample(of Button)) {
  display.text = display.text + e.source.text
}
```

- Drag and drop events are the same: their `e.source` is the control, so
  one `anyDrop(e as DropSample)` can be wired to every list's Drop.
- A control with no method picked for an event runs nothing for it.
- **Group** (a property) collects controls into a list:
  `this.group("digits")` is every control on the form whose Group is
  `digits`, in Tab order — a real Wren List (`for (b in this.group("digits"))
  b.enabled = false`). `this.controls` lists them all.

### Controls made in code

A program makes controls while it runs the way any Wren program makes
widgets. A new control has its type's defaults and is on no form until you
add it. Here the form's Load, wired to `formLoad` in its Events, makes nine:

```wren
import "gui/toolkit" for Window, WindowLoadEvent
import "gui/toolkit" for Button

class Form1 is Window {
  formLoad(e as WindowLoadEvent) {
    _keys = []
    for (i in 0...9) {
      var b = Button.new()
      b.move(10 + i * 30, 50, 28, 28)
      b.text = (i + 1).toString
      b.onClick {|e| display.text = display.text + b.text }
      this.add(b)
      _keys.add(b)
    }
  }
}
```

- `this.add(b)` puts it on the form at its left/top; `this.add(b, box)`
  puts it in a Frame or a Box. `this.remove(b)` takes
  it off again (it keeps its properties and blocks, and can be added back).
- `b.onClick {|e| … }` handles an event with a block that gets the event's
  value; every event has one (`onKeyDown`, `onMouseMove` …), the form too
  (`this.onResize {|e| … }`). It runs **after** the method the control's
  **Events** wire (if any), so both run. These work on the controls you
  placed in the designer, too.
- A block remembers the variables around it, so `var at = i` before
  `b.onClick {|e| open(at) }` gives each square its own number.
- A control made in code has no **Events** rows and is in no Group: give
  it `on<Event>` blocks, and keep it in a variable or a List.
- Controls made in code go away when their form is closed (unloaded).
- **Insert File** (the page button) types a file's text in at the caret.
- Renaming a control keeps its handlers as they are: they are wired to it
  in **Events**, whatever they are called. Renaming the form renames its
  class. Other uses of the old name in your code are marked, not rewritten.
- Undo in the Code tab undoes your typing; in the designer it undoes form
  edits.

## Projects

A project is its forms and its code-only **modules**, all in one `.wrench`
file. The file is plain YAML text: each form's and module's code is an
indented block you can read (and diff) line by line, and a property is only
written when it differs from its default — the Properties window shows those
values in bold.

- The **Project** panel (the Project Explorer) lists them. Double-click a
  form (or press Enter) to open its designer, a module to open its code; the
  panel's buttons are **View Code**, **View Object**, **Add** and **Remove**,
  and its right-click menu adds **Rename** (F2),
  **Set as Startup** and **Project Preferences**. Add Window, Add Module and
  Project Preferences are in the title palette too.
- Each form has a **Design** tab and a **Code** tab, and each module a Code
  tab. Close any tab; the Project panel opens it again. F7 shows the code of
  what is in front, Shift+F7 the active form's designer. The Toolbox,
  Outline follows the active form; Properties shows controls while a Form
  Designer tab is active.
- **Renaming** a form renames its class line; renaming a module renames its
  class (`class Module1` becomes `class Store`). A project is compiled as one
  piece of Wren, so every form and module name is used once in the whole
  project. Controls and commands belong to their form: two forms can each
  have a `button1`.
- **Removing** a form or module asks first, and can't be undone. Removing
  the last form leaves a project of modules only, which starts at
  `Main.run()` (see **Projects without forms**).
- **Project Preferences** opens a tab and saves valid edits as you make them.
  It sets the project's **Name** (what `Program.title()`
  says; blank means the file's name), a **Description**, and the **Startup
  Object**: the form that opens first (the play mark in the Project panel),
  or `Main.run()` — a module that declares
  `class Main` with a `static run()` runs that instead, and shows forms
  itself.
- A form's **StartUpPosition** (in Properties) says where its window opens:
  **Center** (the default) centres it every time; **Remember position**
  centres it the first time, then opens it wherever the user last left it
  (and at the size they left it, when it is resizable).
- A form's window is set by five switches in Properties, each doing what it
  says: **Titlebar**, **Resizable**, **Closable**, **Minimizable** and
  **Maximizable**. Without a titlebar the others do nothing (their rows are
  read-only), and only a resizable form can be maximized. The designer draws
  the same frame the running window gets.

### Projects without forms

A project needs no forms at all. **New Project ▸ Code Only** makes one, and
removing the last form leaves one: its modules, and `Main.run()` as the
startup object. `Main.run()` builds its windows in code from the toolkit's
widgets — `Window.new()`, `Box.new().flow("column")`, `Button.new("OK")` — and shows
them:

```wren
import "gui/toolkit" for Window, Box, Text

class Main {
  static run() {
    Window.new().title("Program").setBodySize(320, 120).children([
      Box.new().flow("column").p(16).children([Text.new("Hello from code.")])
    ]).show()
  }
}
```

- The program runs while a window it showed is open, and ends when the
  last one closes (or on `Program.end()`, or End). A window shown from a
  form's event belongs to that form, and closes when it unloads.
- With no forms, the Toolbox, Outline and Properties say so and offer
  **Add Window**; the project opens on `Main`'s code.
- **Make App** works the same: the made app runs `Main.run()` and quits when
  its last window closes.

### Terminal apps

**New Project ▸ Terminal App** starts with `Main.run()` and no forms. **Start**
opens a Terminal window for the run. Terminal projects run inside Wrench;
**Make App** currently installs windowed projects only. The
**Hello (Terminal)** sample is available as a Wrench project in the shipped
sample files.

`System.print(value)` writes a line. The terminal itself is
`import "system/terminal" for Terminal`: `Terminal.write(text)` writes without a
newline, `Terminal.readLine()` waits for a line and returns `null` at end of
input, and `Terminal.args()` lists the command's arguments. A run ends when
`Main.run()` returns or `Program.end()` is called. The direct Terminal tab
keeps the output visible after the run ends; closing it ends a running program.

### Forms and modules in code

```wren
import "gui/toolkit" for Window, WindowLoadEvent
import "gui/toolkit" for PressSample, Button

class Book is Window {
  addButtonClick(e as PressSample(of Button)) {
    var blank = {"name": "", "phone": "", "email": ""}
    // Opens Card as a dialog and waits for its answer.
    var contact = Windows.Card.showDialog({"contact": blank, "title": "New Contact"})
    if (contact != null) People.add(contact)
  }
}

class Card is Window {
  formLoad(e as WindowLoadEvent) { nameText.text = e.arg["contact"]["name"] }
  okButtonClick(e as PressSample(of Button)) { close({"name": nameText.text}) }
  cancelButtonClick(e as PressSample(of Button)) { close() }
}
```

Each method runs because an **Events** row wires it: Book's `addButton`
Click to `addButtonClick`, Card's Load to `formLoad`, and so on.

- `Windows.<Name>` is one of the project's forms (`Windows.Card`). Your form's
  class can't answer `Card.show()` itself — Wren doesn't inherit statics —
  so `Forms` is where the forms live.
- `show()` loads the form (its Load handler runs, once) and opens its window.
  `hide()` hides it and keeps its controls as they are; `load()` loads it
  without showing; `close()` runs its Unload handler (a **WindowUnloadEvent**)
  and unloads it — shown again
  later, it starts fresh from the designer. `visible` reads (and sets)
  whether it shows.
- **Dialogs.** `showDialog(arg)` loads the form fresh, runs its Load
  handler with `arg` as the WindowLoadEvent's `e.arg`, and shows it
  **modally**: its window is a
  sheet on the form that asked, every other form waits, and `showDialog`
  returns what the dialog passed to **`close(result)`** — `null` for a plain
  `close()` or the window's close box. A dialog ends with `close`, not
  `hide()`; `showDialog()` on a form that is already loaded is an error.
- Using any control or property of a form that isn't loaded loads it first,
  its Load handler included, as VB does.
- A control belongs to its form. Inside that form's code it is a member of
  the form: `nameText.value`, or `this.nameText.value`. Anywhere else —
  another form, a module, the Immediate window — it is
  `Windows.<Name>.<control>`: `Windows.Card.nameText.value = "Ada"`. `this` is the form whose code is
  running.

  ```wren
  import "gui/toolkit" for Window
  import "gui/toolkit" for PressSample, Button

  class Main is Window {
    saveButtonClick(e as PressSample(of Button)) {
      status.text = "Saved"                    // this form's control
      Windows.Log.lastSaved.text = "Saved"       // another form's
    }
  }
  ```

- A name no control, command or member of the form answers (a typo, or a
  control renamed since) is marked with a warning as you type; it fails when
  the line runs.
- A module's classes (`class People`, with `static` methods) are shared by
  every form. The whole project compiles together, so any file can use a
  class declared in another.
- The program ends when no form is loaded any more — closing the last
  window, or `close()` on the last form.

#### More than one window of a form

`Windows.Note` is the form's own window. Give its class a constructor and
each `Note.new(…)` is another window of the same form, with its own
controls, its own fields and its own events — one per open document:

```wren
import "gui/toolkit" for Window
import "system/files" for Files

class Note is Window {
  construct new() {}
  construct new(path) {
    _path = path
    this.key = path
    body.text = Files.readText(path)
  }
  static open(path) {
    var note = Windows.find(Note, path)
    if (note == null) note = Note.new(path)
    note.show()
  }
}
```

- A copy loads the first time anything on it is used, like any form.
  Closing its window unloads it; `Windows.find` no longer finds it, and
  opening its document again makes a new one.
- `key` names a copy (a document's path). `Windows.find(Note, key)` returns
  the loaded copy with that key, or `null`. With StartUpPosition set to
  Remember, each key keeps its own place on the screen; otherwise a copy
  steps down and right of the last window of its form.
- A made app whose **Launched again** (Project Preferences ▸ Manifest) is **Open
  a new window** opens a new copy of its startup form each time it is
  launched while it runs, made as `Windows.<Name>` is (its `construct new()`
  runs, if it has one).

## UserControls

A UserControl is a control made of controls. Its surface is designed like
a form, without a window around it. Each one a form places is an object of
the UserControl's class, with its own controls and fields.

- **Make one:** Project ▸ **Add UserControl**, or select controls on a
  form and right-click ▸ **Make UserControl…** (below). It is listed under
  **UserControls** in the Project Explorer, and its code is `class Rating
  is UserControl { … }`.
- **Place one:** the project's UserControls are in the Toolbox under the
  project's name. Each one wears its own glyph, chosen in its **Icon** row
  (select the surface itself). A new UserControl takes one that no other
  UserControl of the project wears.
- **Its face.** A form reaches a placed UserControl only through what the
  UserControl gives it:
  - **Exposed** (a row of the surface): `title = titleLabel.text`, one per
    line. Each line forwards a property to one of its controls. The
    designer previews it.
  - **Code properties:** a getter and a setter whose parameter is
    annotated (`value=(n as Num)`) get a Properties row on a placed one.
    The form's value is set through the setter when the program starts,
    before any Load. A designer preview receives their stored values as
    data; it does not call the setters.
    A property of any other type (`posts=(list as List(of Post))`, one
    object of the project) has a row that only a formula fills, as a list's
    **Items** is.
  - **Formulas:** each of these properties, and `visible`, `enabled` and
    `tag`, can follow a formula like any control's row. While the formula
    gives null the property is what it was before. In a list's row template,
    `item` is the row's item: a `PostCard` with `post` ← `item` shows one
    post per row.
  - **Raises** (a row of the surface): `Changed(value: num)`, one per line.
    `raise("Changed", {"value": 3})` in its code raises one. A placed one
    has an Events row for it, and its handler's `e` is a
    `RatingChangedEvent` (`e.source` is the placed one, `e.value` the
    field). `raise` runs that form handler before it returns.
  - **Methods:** its public methods are the placed one's.
  - **The placing control's own:** `visible`, `enabled`, `width`, `height`
    and `tag`, read and set from the form's code as on any control.
  - **Slots** (a row of the surface): `body = box`, one per line. Each
    line names one of its containers (a Frame, a Box) as a
    slot. A placed one is then a container: draw or drop a control on it
    and the control sits in that slot (the first slot, or the one under
    the pointer), drawn inside the container, its x and y in the
    container's frame. The controls placed in a slot are the FORM's: its
    names, its handlers, its code reaches them as `nameText`, never
    through the UserControl. A container that has slots of its own (a
    TabbedPane) or lays its children out (a Row) cannot be a slot.
- **As tall as its content.** Put one control in the surface's top-left
  corner, usually a Box whose **Flow** is a row or column, and set its
  **Height Sizing** to Hug. The UserControl is then as tall as that control
  where a form places it with Hug, and so is a list's row whose template is
  one control that hugs: each post in a list takes the lines its text needs.
- **Its controls are its own.** Inside the UserControl's class they are
  members as on a form (`star1`, `this.score`). Code anywhere else cannot
  reach them: `food.star1` on a form is marked as an error
  (`private-member`), and completion offers them only inside. Wren itself
  does not check this when the program runs, so expose what a form needs
  instead.
- **Paint a design preview:** add a Canvas named by `#previewCanvas` above
  the UserControl class, and a static `designPaint(painter, data)` method.
  Other `#preview…` attributes supply literal data to that method; for
  example `#previewHour = 10` supplies `data["hour"]`. Stored values on a
  placed control override those defaults. The method uses the usual
  `Painter`, `Paint`, and `Color` drawing API. Each placed control paints
  once inside its own area, in its own worker. The designer does not send
  input, run Load, start timers, or allow system service calls. A failed
  preview shows an error in that control and opens **Output** with the full
  message. `DesignContext.isDesignMode` is true in preview code and false
  in a running Wren app; use it to keep runtime animation out of designs.
- **Make UserControl…** turns the selected controls (one container's) into
  a new UserControl placed where they were, in one undo step. The handlers
  wired to their events move with them when they use nothing the form
  keeps, and so do the form's methods only those handlers call. The
  dialog names each forwarded property after its control and property
  (`label1Text`); type another name in its field to use that instead. The form's code that reads or writes a moved control's property
  goes through a forwarded property instead. A handler that also uses
  something the form keeps, or a call to a moved control's method, stops
  the command, which names it.
- **Libraries and packs:** a library's UserControls, and those of the
  packs in `Library/wrench/Controls`, are in the Toolbox too (see
  Libraries).

## Libraries

A project uses another project's code by importing it, with Wren's own
`import` and the other project's file. A library kept in your library
folder (`Library/wrench/Libraries`, where Wrench puts the Card Table Library
the card games use) is named with `@libraries/` and its file name:

```wren
import "@libraries/Contacts.wrench" for Contacts
```

- The import line is the reference: there is no list of libraries anywhere
  else. Delete the line and the project no longer uses the library.
- A library is an ordinary project. What it shares is the classes in its
  **modules** and its **UserControls**; its forms are for running it on its
  own (a form to try it out) and are not imported.
- A library's UserControls are controls of every project that imports it.
  The Toolbox shows them under the library's name, after the project's
  own, and a form places one as it places any control: its Properties
  rows, its Events rows and its members are the ones the library gave it.
  Its controls stay the library's; to change it, open the library. A
  library UserControl named like the project's own, or like another
  library's, is marked on its import line and stops Start there.
- **Controls packs.** Every project in `Library/wrench/Controls` is a pack:
  its UserControls are in every project's Toolbox, under the pack's name,
  whether the project imports it or not. Placing one on a form adds the
  import line to that form's code (`import ".../Controls/Review
  Controls.wrench" for Rating`), or adds its name to that form's import of
  the pack, so the project uses the pack like any library from then on.
  Undo takes the control away; the import line stays, as code. A pack
  saved, added or removed shows in the Toolbox at once. The Dinner Review
  sample places Rating and Scale from the Review Controls pack.
- The path is the library's file. `@libraries/…` is a file in your library
  folder, from any project. Any other path can be relative to the importing
  file (`import "Contacts.wrench"`, `import "../Libraries/Contacts.wrench"`),
  and a library's own imports are relative to the library. A project that
  has not been saved yet is a draft in `Library/wrench/Drafts`, so a relative path
  is relative to that; an absolute path and `@libraries/…` work from anywhere.
- A library can import other libraries. Two imports of one file, however
  they spell its path, are the same library.
- A missing file, a file that is not a project, or a name the library does
  not declare is marked on the import line as you type, and stops Start
  there.
- The editor knows a library's classes: completion offers them (choosing
  one the project does not import yet adds it to the import line), a hover
  shows their comments and where they are declared, and Go to Definition
  (F12) opens the library in its own Wrench window at that line. A library
  class cannot be renamed from here; open the library to rename it.
- The Project Explorer lists the libraries under **Libraries**, each with
  its modules and UserControls; double-click one, or right-click ▸ **Open in Wrench**, to
  edit it. A library that cannot be read is dimmed. When the library is
  saved in another window, this project sees the change at once.
- In the Call Stack a frame inside a library is its own row
  (`Contacts › Contacts.add, line 12`); choose it to open the library there.
- A run-time error inside a library names the library, its module and the
  line there.
- Every Start uses the libraries as they are then: change a library and the
  next run of every project that imports it has the change. A made app keeps
  the libraries it was made with; make it again to take a change.

## Add-ins

Wrench has no add-in manager. An add-in is any program that tells Wrench
what to do: a Wrench project (run it, or make it an app), a Scribe script,
a droplet or a folder action. They use Wrench's own verbs:

```wren
import "apps" for Wrench

Wrench.open({"path": "/Home/Documents/Book.wrench"})
var name = Wrench.addControl({"type": "Button"})
Wrench.setProperty({"object": name, "property": "text", "value": "OK"})
Wrench.insertCode({"code": "// Checked.", "line": 1})
Wrench.run({})
```

- `open({path})` opens a project in its own window and brings it to the
  front. The other verbs work on the project in front.
- `addControl({type, name?, form?})` adds a control of a Toolbox type below
  the form's others, and answers its name (the Toolbox's next one, like
  `button3`, when you give none). `form` is a form's name; without it, the
  form the designer shows.
- `setProperty({object?, property, value, form?})` sets a property of a
  control, or of the form when there is no `object`, with the same checks
  as the Properties window. `property` is the property's name in code
  (`text`, `width`, `enabled`).
- `insertCode({code, into?, line?})` puts lines into a form's or module's
  code (`into` is its name), before `line` or at the end, and answers the
  line they start at.
- `run({})` and `end({})` start and end the program; `save({})` saves it,
  and `content({})` answers the project file's text.
- Each change is one step in that project's History, named as if you had
  made it ("Add button3"), so Undo takes it back. Nothing changes while the
  program runs.
- The first time a program tells Wrench anything, the desktop asks whether
  scripts may control Wrench.

## Commands and the toolbar

A form has no menubar and no titlebar menu. Its actions are **commands**
(the toolkit's [Command](help://ref:gui/commands:Command)), each shown
wherever the form puts it:

- **the title list**: click the window's title (or press ⌘/Ctrl+Shift+P)
  for the command palette; the form's *title list* is the short list of
  its own rows at the top, ahead of the system's Toolbar and Window
  commands. Typing searches every command of the form, in submenus too.
- **the toolbar slot**: the strip under the titlebar, drawn only while it
  holds a command. It is the same strip every Yore app has, so the user can
  right-click it to hide it, show labels, or **Customize Toolbar…**.
- **popup menus** you design and pop up in code.
- **keys**: a command with a **Shortcut** runs from its key while the
  form's window is active.

Build them in the **Commands** panel (**Commands** in the title palette, or
**Panels▾**). It is one tree with four sections:

- **Commands**, filed under their **Group** headings (the palette uses the
  same headings). **Add Command** puts a new one after the selected one in
  its group; **Add Submenu Command** makes a command whose children are its
  submenu. **Indent** moves a command into the submenu of the one above it,
  **Outdent** back out; **Move Up**/**Move Down** reorder, and you can drag
  rows (onto a group heading to change its Group, onto a command to put it
  in its submenu) or press F2 to retype a command's text. A submenu holds
  no separators.
- **Title List**, **Toolbar** and **Popup Menus**: ordered lists of
  *references* to commands. Drag a command onto a list (or use its
  right-click menu: **Add to Title List / Toolbar / Popup**) to add it, drag
  a reference within the list to reorder, drag it out onto the Commands to
  remove it. **Add Separator** puts a rule in the selected list. The
  Toolbar's row sets whether its buttons show **icons** or **icons and
  text**; a toolbar can also hold **space** and **flexible space** (use
  **Form Toolbar…** below). **Add Popup** and **Delete Popup** make and
  remove designed popup menus; each is named like a control.
- The grid below sets the selected command's **Text**, **(Name)**,
  **Icon** (a glyph name), **Group**, **Shortcut** (type `Ctrl+S`,
  `Ctrl+Shift+Z`, `F5`, `Alt+Up`, or `⌘S` — Ctrl means ⌘ on a Mac and ⌃ is
  the Control key itself; Alt without Ctrl never goes with a letter, digit
  or Space, since Option types a character with those and Alt+letter is an
  access key; the grid warns when another command has the key or it is a
  system key such as Ctrl+Z),
  **Toggle**, **Checked**, **Enabled**, **Handler** and **Tag**.
- A new command's name follows its text — "Open" under File is `fileOpen` —
  until you rename it. Names follow the control rules: lowerCamel, unique
  on the form, and not one every form already has (`add`, `key`, `display`
  …: the editor says which).

Every change is one step in **History**, so Undo takes it back. The Outline
lists the commands and popups under the form's controls.

A command's **Handler** is the method running it calls; empty, running it
does nothing. **View Code** on a command with no Handler wires it to a new
method named for the command (`fileOpenRun`) and writes it.

The designed form shows its toolbar strip under its title bar, exactly as
the running window will. Click the strip, or choose **Form Toolbar…** in
the title palette, to open the **Customize Toolbar** sheet over the form's
commands: it sets the arrangement a fresh profile gets, one step in
History. A user's own changes to the running window's toolbar are kept per
form and never touch the project.

### Commands in code

Each command is a [Command](help://ref:gui/commands:Command), named like a
control: `viewWordCount` in the form's code. Its handler gets a
**CommandRunEvent**, whose `command` is the command that ran. With
`viewWordCount`'s Handler set to `viewWordCountRun`:

```wren
import "gui/commands" for CommandRunEvent

viewWordCountRun(e as CommandRunEvent) {
  viewWordCount.checked = !viewWordCount.checked
  count.visible = viewWordCount.checked
}
```

A **Toggle** command shows its check mark but does not flip itself: the
handler sets `checked`, as above.

Give several commands the same **Handler** and one method serves them all:
`e.command` is the one that ran, and `e.command.tag` tells them apart. A
command can also take a block, which runs after its handler:

```wren
fileExit.onRun {|e| this.close() }
```

Code can set `label`, `icon`, `group`, `tooltip`, `checked`, `enabled` and
`tag`, and call `shortcut("mod+p")`; the toolbar button, the palette and
the keys show the change at once, so a toolbar button is disabled by
`export.enabled = false`. `run()` runs a command as its button does.

A shortcut is a **chord**, written the same way in code and in the file:
modifiers, then one key, joined by `+` and in lowercase — `mod+s` (Ctrl, or
⌘ on a Mac), `mod+shift+z`, `ctrl+tab` (the Control key itself, on a Mac
too), `alt+f4`, `f5`, `mod+arrowup`. The Shortcut row takes what you type
(`Ctrl+S`, `⌘S`) and keeps its chord; Wrench refuses to open a project whose
file spells a shortcut any other way, and says which chord to write.

`Command.new(id, label)` makes a command in code, and a window takes it
with `addCommand`. A designed form already has its title list and toolbar
(its commands' ids are their names); a window made in code gives them with
`titleCommands` and `toolbar` (`"separator"` is a rule, `options.id` names
the toolbar so the user's own arrangement is saved):

```wren
import "gui/commands" for Command
import "gui/toolkit" for Window

var win = Window.new({"frame": {"name": "notes"}}).title("Notes")
var share = Command.new("notes.share", "Share…").icon("handshake")
  .group("Share").onRun {|e| invite() }
win.addCommand(share)
win.titleCommands(["notes.share"])
win.toolbar(["notes.share"], {"id": "notes"})
win.show()
```

A command can have a submenu of other commands (`submenu([a, b])`) or of a
[Menu](help://ref:gui/toolkit:Menu): rows made in code, such as a File ▸
Recent list that grows as files open. `Menu.new(text)` makes a row
(`import "gui/toolkit" for Menu`; `.onClick {|e| … }` gives it its block),
and `add(row)`, `add(row, index)`, `remove(row)`, `clear()` and `items()`
edit a menu:

```wren
import "gui/toolkit" for WindowLoadEvent
import "gui/toolkit" for Menu

formLoad(e as WindowLoadEvent) {
  _recent = Menu.new()
  fileRecent.submenu(_recent)
}

remember_(path) {
  _recent.add(Menu.new(path).onClick {|e| open(path) }, 0)
  fileRecent.enabled = true
}
```

`this.popupMenu(menu)` pops a menu up at the mouse;
`this.popupMenu(menu, x, y)` puts it at a point in the form. A designed
popup is a variable named like a control. Wired to the form's MouseUp:

```wren
import "gui/toolkit" for MouseSample

formMouseUp(e as MouseSample) {
  if (e.button == "right") this.popupMenu(editPopup)
}
```

A shortcut runs its command while the form's window is the active one, if
the command is enabled, and a focused text field keeps the editing keys
(Ctrl+C, Ctrl+Z…). A wallpaper form's shortcuts run only while the desktop
itself has the focus. The browser keeps a few keys for itself (Ctrl+N,
Ctrl+T, Ctrl+W).

The **Address Book** sample has a File submenu with shortcuts and a Recent
list made in code, a checked View command, and a popup that opens on a
right-click.

## Run

- **Start** (F5) runs the selected Run Target: its startup form opens in its own
  window, exactly the size you drew it, where its StartUpPosition says; or
  `Main.run()` runs. A syntax error in any form or module stops Start and puts
  the caret on the line.
- A handler runs to its end unless it waits — for a Dialog, `showDialog()`,
  a sleep (`Time.sleep(500)`), a download or a connection. While it waits,
  other events and timer ticks run, as with `await` in TypeScript; the waiting
  handler carries on when its answer comes. Code that must not run twice at
  once disables its button while it waits. An event that runs while a handler
  waits runs on its own: if it fails, Output and the error sheet name it, and
  the waiting handler carries on waiting. A `Fiber.try` around the waiting
  call catches only that call's own errors.
- Code runs off the desktop's thread, so a runaway loop never freezes the
  desktop. **End** stops it at once. A handler that runs for about five
  seconds without returning brings up "… is not responding": **End** stops
  that handler (Output says "Ended (not responding)") and the form keeps
  running; **Wait** gives it more time. If the stopped event ran during another
  handler's wait, **End** stops that waiting handler too.
- `System.print` writes to the **Immediate** window. Its command line runs a
  line of Wren inside the running program, between events:
  `Windows.Form1.input1.value = "hi"` changes the live form, and a bare
  expression (`Windows.Form1.listView1.rowCount`) prints its value. It runs at
  the program's top level: `this` means nothing there, so reach a form as
  `Windows.Form1` and its controls through it. In break mode it runs in the
  stopped method, where the form's controls are members again. The command
  line is a Wren editor with completion, hover and signature help: **Enter**
  runs it, **Shift+Enter** starts another line, and **Up**/**Down** on its
  first/last line bring back earlier entries. `Ctrl+.` (or right-click ▸
  **Quick Fix…**) offers the same fixes as a Code tab — a misspelt
  `Windows.Form1.input1.vlaue` becomes `value` — and `Ctrl+T` goes to any
  symbol in the project.
- The **Output** panel logs each run. A run-time error stops the program on
  the line that failed and asks **End**, **Debug** or **Continue**: Debug
  is break mode on that line (see Debugging), Continue lets the error end
  the handler and keeps the program running, End ends it. The error shows
  in Output with its line (click it to jump). While the sheet is up the program
  keeps running; a second error goes to Output.
- **Watches**: add a Wren expression (`Windows.Form1.input1.value.count`) and
  it is re-read after every event while the program runs, and at every stop
  in break mode (where the stopped form's controls are members: `input1`). A
  mistake shows `<error>`. Each value says its class (`count as Num = 3`),
  and the line you type a watch into is a Wren editor like Immediate's.
- **Edit and Continue.** While a program runs, the form and its controls
  are locked, but the code is not: change a handler and the next event runs
  the new code. The running form keeps its state — what you typed into it,
  and its `_fields`. An edit applies when you pause typing, or at once with
  **Apply Code Changes**; Output says "Applied changes to Form1". If a
  handler is waiting (for a Dialog, a sleep, a download), the edit applies
  when the program next goes quiet; the waiting handler finishes with the code
  it started with. If a handler is busy computing, the edit waits for it to
  return. A syntax error marks the line and the old code keeps running.
  Each form's code swaps on its own: edit `Card` while the program runs and
  the next `Card` event runs it. Some edits can't reach a running program:
  adding, removing or reordering a `_field`, removing a method or changing
  its parameters, changing what the form inherits from, changing code
  outside the form's class, or changing a module. Typing
  notes that once in Output; Apply Code Changes asks **Restart** or **Keep
  Editing**. What a script or a partner changed is applied only by Apply Code
  Changes.
- Start asks first about a project that was not written on this computer, or
  that a script or a partner changed, and about each library it imports from
  somebody else. **Always** keeps the answer for that text, and what you write
  from there on is yours. **Save** takes over what a script put in. Run
  Tests asks the same question, and one yes is enough for both, and for the
  designer's previews, until somebody else changes the project. What starts by
  itself never asks: tests on save and previews stay off until you say yes, and
  Output says so.
- Closing a form's window runs its Unload handler; **End** closes every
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
  is highlighted, the toolbar says **Paused at Form1:12**, and the Locals and Call
  Stack panels open the first time. **Continue** (F5, the Start button)
  runs on. **Break** (Ctrl+Break, or the pause button) stops a running
  program at its next line — the way out of a runaway loop. If nothing is
  running (the program is waiting for an event), Output says so.
- **Stepping.** **Step Into** (F8) runs one line and stops, following a
  call into its procedure — into another form or a module too. From design
  mode, Step Into and Step Over start the program and stop at the first line
  of your code that runs: the startup form's Load handler, `Main.run()`, or —
  when the startup object runs none — the first handler an event runs. A
  timer's block or an `on<Event>` function stops at its breakpoints like any
  method. **Step Over** (Shift+F8) runs the line's calls without stopping in
  them. **Step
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
- **Locals** shows the stopped procedure's variables with the class of
  each value (`title as String = "Ada"`) — `this` is the form,
  and a handler's `e` expands to its fields (`key`, `x`, `shift` …) —
  then the project's own **Globals** (not the temporary classes an edit
  while running compiles). Lists, maps and objects expand: an
  object shows its `_fields`. **Call Stack** lists the calls that led here
  (the prelude's and Wren's own code show as one `[Library code]` row);
  pick one to see its line and its variables in Locals.
- **Looking at values.** Rest the pointer on a name in the code (`title`,
  `input1.value`, `_count`) to see its value; **Quick Watch** (Shift+F9)
  shows the expression at the caret with its fields — change it and press
  Enter to read the new one — and **Add Watch** keeps it in Watches. The
  Immediate window runs lines in the stopped procedure: `count = 0` changes
  its variable. While stopped, completion in Immediate, Quick Watch and the
  watch line knows the stopped procedure's variables and their classes:
  `contact.` offers a Contact's members.
- **Check types while running.** Annotations never change what a program
  does, unless you ask: **Project Preferences ▸ Check types while running in
  Wrench** tests each annotated parameter as its method is called and each
  annotated result as it returns, and a value that doesn't fit stops the
  run there like any error (`TypeError: expected String for 'who', got
  Num`). Only classes are tested — `List(of String)` is checked to be a
  List — and a made app never checks (see Types).
- **Evaluating runs code.** A data tip, Quick Watch, a watch or an
  Immediate line that calls a method or reads a property really calls it —
  `input1.value` asks the control, and `list.removeAt(0)` removes an item. Code
  that never returns is stopped after a few million steps.
- **Editing in break mode.** Edit the code while stopped and it applies the
  same way it does while running: the stopped procedure goes on with the
  code it started with, and the next call runs your edit. To run the edit
  in the stopped procedure too, put the caret on the edited line and Set
  Next Statement: the procedure switches to the edited code there (its
  variables kept) and Continue runs it.
- **End** works in break mode too, and "not responding" never appears while
  the program is stopped.

## Testing

A project can carry its own tests. **Add Test** in the title palette adds a
test file — listed under **Tests** in the Project Explorer, with a Code tab
like a module's — that starts with one passing test:

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake

Testie.test("Test1") {|it, skip|
  it.should("pass") {
    Expect.value(1 + 1).toEqual(2)
  }
}
```

The project's forms, modules and records are compiled in beside every test
file, so a test uses a module's class (`Contacts.add(…)`) without importing
it. A test file is never part of the program: Start, Make App and the
program's own code never see it.

### Writing tests

Tests are written with **testie**, the Wren test library Wrench runs (the
same one Scribe can run):

- **A suite** is `Testie.test("name") {|it| … }`. Inside it,
  `it.should("…") { … }`, `it.test("…") { … }` and `it.must("…") { … }`
  each declare one test (three spellings of the same thing). Group tests
  with `it.describe("…") { … }` or `it.context("…") { … }`; the Tests panel
  shows a test's name as its path (`Shopping list › adding › keep items in
  order`).
- **Skipping.** `it.skip("…") { … }` declares a test that does not run. The
  suite's block may take a second parameter, the skipper: change
  `it.should` to `skip.should` (or `skip.test`, `skip.must`) to park a test
  without rewriting it.
- **`it.beforeEach { … }`** runs before every test and
  **`it.afterEach { … }`** after every one, passed or failed. An `afterEach`
  that fails fails its test.
- **Expect.** `Expect.value(actual)` (also `Expect.that(actual)`, or
  `it.expect(actual)`) checks a value: `toEqual(v)` / `toBe(v)` (lists and
  maps compare item by item), `toNotEqual(v)` / `toNotBe(v)`,
  `toBeGreaterThan(v)`, `toBeGreaterThanOrEqual(v)`, `toBeLessThan(v)`,
  `toBeLessThanOrEqual(v)`, `toIncludeSameItemsAs(list)` (any order),
  `toBeNull()` and `toBeDefined()`. For a block, `toAbortWith(message)`
  expects it to abort with exactly that message and `toNotAbort()` expects it
  not to. The first check that fails ends the test; the Tests panel shows its
  message with the expected and received values.

```wren
import "wren-testie/testie" for Testie, Expect

Testie.test("Shopping list") {|it, skip|
  var items = []
  it.beforeEach { items.clear() }

  it.describe("adding") {
    it.should("keep items in order") {
      items.add("milk")
      items.add("eggs")
      Expect.value(items).toEqual(["milk", "eggs"])
    }
    it.test("count them") {
      items.add("milk")
      Expect.value(items.count).toBeGreaterThan(0)
    }
  }
  it.context("mistakes") {
    it.must("refuse an item that is not there") {
      Expect.value(Fn.new { items[3] }).toAbortWith("Subscript out of bounds.")
    }
  }
  skip.should("sort them") {
    Expect.value(items).toIncludeSameItemsAs([])
  }
}
```

- **Time limits.** Each test may run for 5 seconds; then it fails with
  "Timed out after 5000 ms" and the file's next test runs. Give a suite more
  (or less) with an options map: `Testie.test("Import", {"timeout": 20000})
  {|it| … }`. A test that is stuck waiting for something that never answers
  stops its file: its later tests show "Not run: an earlier test in this file
  timed out".
- **A reporter of your own.** Under Wrench, results go straight to the
  Tests panel and the suite prints nothing. Pass `{"reporter": SomeClass}`
  to hear each result yourself: the class is made with
  `new(suiteName)` and is called `start(count)`, `section(name)`,
  `success(name)`, `fail(name, failure)`, `skip(name)` and `done()`, in
  order. `failure.error` is the message, and under Wrench `failure.line` is
  the line of the test file it failed on. What a reporter prints shows in
  Output.

```wren
import "wren-testie/testie" for Testie, Expect

class Tally {
  construct new(suite) {
    _passed = 0
    _failed = 0
  }
  start(count) {}
  section(name) {}
  success(name) { _passed = _passed + 1 }
  fail(name, failure) {
    _failed = _failed + 1
    System.print("%(name): %(failure.error)")
  }
  skip(name) {}
  done() { System.print("%(_passed) passed, %(_failed) failed") }
}

Testie.test("Arithmetic", {"reporter": Tally, "timeout": 2000}) {|it|
  it.should("add") { Expect.value(1 + 1).toEqual(2) }
}
```

### Testing forms

`system/testing` starts the project inside a test and drives its forms the
way a user would. Each test gets a fresh program: nothing one test did is
left for the next.

- **`TestRun.start()`** starts the project at its startup form, runs its
  Load handler, and answers that form as a **TestWindow**. Calling it again in
  the same test answers the same form. **`TestRun.open("Settings")`** starts
  the project with another form as the startup form, and
  `form.app.open("About")` shows another form of the running program.
  `form.app.window("Compose")` is one the program has opened itself (the
  last, when it opened several).
- **`form["name"]`** is the named control — the live widget, so read any of
  its properties (`form["status"].text`, `form["add"].enabled`). It is
  declared as a `Widget`; to get an Input's own members completed, check it
  first: `if (entry is Input) …`. A name the form does not have fails the
  test. A control in a list's row is named by the list and the row, from 0:
  `form["taskList[1].doneBox"]`. One inside a placed UserControl is named
  after it, `form["score.stars"]`, and the two combine:
  `form["feed.posts[0].card.title"]`. `form.name` is the
  form's name and `form.shown` whether it is on screen.
- **Drivers** act as the user would, then wait until the handlers the event
  ran — and the dialogs they asked — have finished. A timer a handler starts
  does not fire on its own: the clock stands still until `advance` moves it.
  The drivers are:
  - `click(name)` and `doubleClick(name)`.
  - `type(name, text)` replaces the control's text, as pasting would, and
    raises its input event once. No key handlers run.
  - `press(key)` or `press(key, {"ctrl": true})` (also `"shift"`, `"alt"`,
    `"meta"`) sends KeyDown and KeyUp to the control a driver last touched,
    or to the form when there is none. It runs the program's key handlers
    only: Enter on a focused Button does not click it — use `click`.
  - `select(name, value)` picks an item in a list or drop-down.
  - `drag(from, to)` drags one control onto another.
  - `pointer(name, "down" | "move" | "up", x, y)` sends one pointer event
    at a point inside the control (a Canvas, say), with the left button.
    `pointer(name, phase, x, y, "right")` (or `"middle"`) uses another
    button. A down holds its button until an up releases it: an up with no
    button releases every held button (and reports the last one pressed),
    an up with a button releases only that one. A move reports the buttons
    held in `e.buttons` (none for a hover). A right press runs the mouse handlers only; it opens no
    context menu.
  - `advance(ms)` moves the program's clock on; the timers due fire in
    order.
  - `frame(name, elapsed)` runs an animated Canvas's Update and Paint
    handlers, advancing its clock by `elapsed` seconds.
  - `cellCommit(name, col, row, text)` edits a Sheet cell (columns and rows
    start at 1).
  - `close()` closes the form, as its close box would.

  Driving a hidden or disabled control, a form that is not shown, or a
  program that has ended fails the test, naming what was refused. A handler
  that fails fails the test with its own error.
- **What a Canvas draws.** `form.paint("board")` runs the Canvas's Paint
  handler once, at its size, and answers the frame it drew: `rects`,
  `circles`, `texts`, `lines` (each with its coordinates and colour),
  `paths` (how many), `commands` (every Painter call), `size`,
  `textAt(x, y)` (the text drawn over a point) and `pixel(x, y)`
  (`[r, g, b, a]` as the light theme paints it). The form need not be
  shown.
- **Document apps.** `form.documentValue` reads the current document's
  content, and `form.exportAs("csv")` runs its export handler on that value.
  An app that only shows files asks which one with the Open dialog:
  `Fake.dialogs.answer("open-file", path)` before `TestRun.start()` picks it.

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
import "gui/toolkit" for Input

Testie.test("Shopping") {|it|
  it.should("add what was typed, and empty the field") {
    var form = TestRun.start()
    form.type("entry", "milk")
    form.click("add")
    Expect.value(form["status"].text).toEqual("1 item")
    var entry = form["entry"]
    if (entry is Input) Expect.value(entry.value).toEqual("")
  }
  it.should("add on Enter as well") {
    var form = TestRun.start()
    form.type("entry", "eggs")
    form.press("Enter")
    Expect.value(form["status"].text).toEqual("1 item")
  }
  it.should("draw a bar per item") {
    var form = TestRun.start()
    form.type("entry", "milk")
    form.click("add")
    var frame = form.paint("chart")
    Expect.value(frame.rects.count).toEqual(1)
    Expect.value(frame.textAt(4, 12)).toEqual("milk")
  }
}
```

### Fakes

In a test the program talks to a fake desktop, made fresh for every test.
`Fake` arranges it before the program runs and reads it afterwards:

- **`Fake.files`** — the program's files. `write(path, text)` puts one
  there; `read(path)`, `exists(path)` and `list(folder)` read what the
  program wrote. It starts empty.
- **`Fake.http`** — the web. `respond(url, body)` (a 200) or
  `respond(url, status, body)` stubs a URL; `requests` lists every URL the
  program asked for. A URL with no answer fails the test.
- **`Fake.dialogs`** — `answer(match, choice)` queues the answer for the next
  dialog whose message contains `match` (`""` matches any); answers are
  taken in order, and `shown` lists every message a dialog showed (`"? …"`
  for a prompt). A dialog with no answer queued, or one the next answer does
  not match, fails the test. An alert only shows its message: it takes no
  answer. The colour, font and file pickers show no message, so queue
  `answer("", …)` for each. Use `null` as the choice to cancel a prompt.
- **`Fake.clock`** — the program's `Date` and its timers. It reads
  10:08:30 on 23 September 2003 and does not move by itself: `advance(ms)`
  moves it (as `form.advance` does), `set(epochMs)` sets another instant,
  and `now` reads it.
- **`Fake.clipboard`** — `read()` and `write(text)`.
- **`Fake.audio`** — `played` lists every tone the program played.
- **`Fake.printer`** — `pages` counts what the program printed and `text`
  is every line of it.
- **`Fake.mail`** — the program's mailbox. It starts empty.
  `receive({"fromName": …, "subject": …, "body": …})` delivers a letter to
  the Inbox: every `Mail.watch` hears it, and the call returns once the
  program has handled it. `list("Inbox")` (or `"Drafts"`, `"Sent"`,
  `"Outbox"`) reads a folder, newest first, and `sent` is what the program
  sent. A letter the program sends to its own address arrives in its Inbox.
- **`Fake.shelf`** — what `Packages` and `Sync` see: one package, `omnia`,
  not installed, and one synced folder, `share-1` (Recipes). `packages` and
  `shares` read them, with whatever the program installed, removed or
  paused. `setPackageState(id, "current" | "stale" | "missing")`,
  `addPackage(id, title)`, `createShare(name, folder)` and
  `setSharePaused(id, paused)` arrange them.
- **`Fake.sharing`** — what the desktop shares: it starts as "Ada's Desk",
  with file sharing on and `/Shared` shared. `computerName`, `fileSharing`
  and `sharedFolders` read it, with the program's own changes;
  `setComputerName(name)`, `setFileSharing(on)`, `shareFolder(path)` and
  `unshareFolder(path)` change it, as a user in Settings would. The name
  has no change event: the program reads it when it next asks. The other
  three run the program's `Sharing.onFileSharingChange` /
  `onSharedFoldersChange` blocks before the call returns. Your desktop's
  real sharing is never touched.
- **`Fake.terminal`** — the terminal of a terminal program: its arguments
  (`setArgs([…])` before it starts, `args`), the lines typed into it and
  everything it wrote. See *Testing a terminal program* below.
- **Random numbers are not faked.** `Random.new()` seeds itself from the
  real clock. For a test to repeat, let the program take a `Random` and give
  it one with a seed: the same seed makes the same numbers every run.
- **`Fake.random`** — the seed every `Random.new()` with no seed follows.
  A test starts at seed 1, so code that rolls dice rolls the same numbers
  every run, with nothing to arrange, and a test can expect the exact
  rolls. Each `Random.new()` still gets a stream of its own, so two dice
  differ, and a `Random.new(42)` seeded in the code is unaffected.
  `seed(n)` picks another seed for the program and `current` reads it. The
  program takes its seed when it starts, so call `seed(n)` before
  `TestRun.start()`; a program already running keeps its own. The test
  file's own `Random.new()`s — a project class the test makes itself
  included — start every test at seed 1, whatever `seed(n)` says.

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake

Testie.test("Weather") {|it|
  it.should("fetch the saved city's forecast") {
    Fake.files.write("/Home/Documents/city.txt", "Lisbon")
    Fake.http.respond("https://example.com/forecast/Lisbon", "Sunny")
    var form = TestRun.start()
    form.click("refresh")
    Expect.value(form["forecast"].text).toEqual("Lisbon: Sunny")
    Expect.value(Fake.http.requests).toEqual(["https://example.com/forecast/Lisbon"])
  }
  it.should("ask before forgetting the city") {
    Fake.files.write("/Home/Documents/city.txt", "Lisbon")
    Fake.dialogs.answer("Forget", true)
    var form = TestRun.start()
    form.click("forget")
    Expect.value(Fake.dialogs.shown).toEqual(["Forget Lisbon?"])
    Expect.value(Fake.files.exists("/Home/Documents/city.txt")).toEqual(false)
  }
}
```

```wren
import "random" for Random
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake

// In the project: a die that rolls on a Random of its own, and a form
// whose roll button shows Die.new().roll() in its result Text.
class Die {
  construct new() { _random = Random.new() }
  roll() { _random.int(1, 7) }
}

Testie.test("Dice") {|it|
  it.should("roll the same numbers every run") {
    var die = Die.new()
    Expect.value([die.roll(), die.roll(), die.roll()]).toEqual([1, 2, 6])
  }
  it.should("start the program on another seed") {
    Fake.random.seed(42)
    var form = TestRun.start()
    form.click("roll")
    Expect.value(form["result"].text).toEqual("4")
  }
}
```

### The network

`FakeNet` (`import "net/testing" for FakeNet`) is the YoreNet around the
program: other desktops in its rooms, other people in its chat rooms and
other members of its sessions. It starts empty every test. Each call that
reaches the program returns once the program's handlers have run, and
whatever they set off on the network in turn (a reply in a room, a chat
line, a session edit); a handler that fails fails the call with its
error, as `Fake.mail.receive` does. A program that never stops talking
to itself fails the call with "did not settle". The test file is the
same desktop as the program: its own `Rooms`, `Chat` and `YoreLink`
calls act as the program's peer `"me"` and its user "Ada". A peer or
member kept past its test aborts when used.

- **`FakeNet.rooms`** — `join(room, peer)` puts another desktop, with the
  peer id `peer`, in the program's `Rooms` room (the program's own id is
  `"me"`; pass `{"app": …}` when the program joined with one; joining
  again as a peer still there answers the same peer). The peer
  `send(channel, data)` (or `send(channel, data, to)`) to the room and can
  `leave()`; `peers()` lists who else is there. `sent` is every message
  the program sent: its `room`, `channel`, `from`, `to` and `data`.
- **`FakeNet.chat`** — `join(room, screenName)` puts someone in the
  program's `Chat` room. They `send(text)` (or `send(text, {"action":
  true})`), `setTopic(text)` as an operator, and `leave()`. `lines(room)`
  is everything said there, `members(room)` everyone in it (the program's
  user, "Ada", included) and `topic(room)` the topic. `join(room, "Ada")`
  brings in someone else called Ada, not the program's user.
- **`FakeNet.sessions`** — `join(invite, screenName)` joins one of the
  program's YoreLink sessions as someone else, and
  `host(screenName, {"name": …})` hosts one for the program to join; both
  answer a real `Session`, edited as the program edits its own. `invites`
  lists the sessions the program hosted. An edit the test makes on such a
  session reaches the program a moment later: call `sync()` before reading
  the program's side. The program's own edits need nothing — a click or
  any other driver call waits for them.

- **`FakeNet.microblog`** — `person(name)` is someone on the program's
  `Microblog`. They `post(text)`, `reply(id, text)`, `like(id)`,
  `repost(id)` (with a comment, a quote), `deleteNote(id)` and
  `message(text)` the program's user. `posted` is what the program's user has
  posted, each with its `id` and `text`.

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
import "net/testing" for FakeNet

Testie.test("Lounge") {|it|
  it.should("show who spoke last") {
    var form = TestRun.start()
    FakeNet.chat.join("lounge", "Grace").send("hello")
    Expect.value(form["lastLine"].text).toEqual("Grace: hello")
  }
  it.should("put the other player's move on the board") {
    var form = TestRun.start()
    form.click("host")
    var linus = FakeNet.sessions.join(FakeNet.sessions.invites[0], "Linus")
    linus.map("board").set("4", "X")
    FakeNet.sessions.sync()
    Expect.value(form["cell4"].text).toEqual("X")
  }
}
```

### Testing a terminal program

A terminal project (Project Properties ▸ App ▸ Type: Terminal) shows no
form, so `TestRun.start()` refuses it. **`TestRun.terminal()`** starts its
`Main.run()` instead, runs it until it asks for a line
(`Terminal.readLine`) or ends, and answers its terminal, which is also
`Fake.terminal`. Calling it again in the same test answers the same
program while it runs; once it has ended, it starts it again.

- **`setArgs(["a", "b"])`**, before the program starts, sets what
  `Terminal.args()` reads; `args` reads it back. Each test starts with none.
- **`type(line)`** answers the waiting `readLine` with the line, then waits
  until the program asks for the next one or ends. **`close()`** ends the
  input: that `readLine`, and every one after it, answers `null`. Typing
  into a program that has not started, or has ended, fails the test.
- **`output`** is everything the program wrote — `Terminal.write` and
  `System.print` alike — in order, from the start of this run.
- **`waiting`** is whether it is waiting for a line, **`ended`** whether
  `Main.run()` has finished, and **`exitCode`** how: `0` when it returned,
  `1` when it failed, `null` while it runs. A program that fails ends with
  its message in **`error`**; that does not fail the test by itself, so
  check `exitCode`.

While `Terminal.readLine()` waits for a line, a timer that comes due, a
letter or a network message runs inside the wait, as it does while a
dialog waits; `readLine` goes on waiting after it. In a test,
`Fake.clock.advance`, `Fake.mail.receive` and the rest return once it has
run. What `Main.run()` itself set off before it began waiting (a change
it made, which its own handler hears) runs once `Main.run()` ends; a test
call that would wait for that fails, saying the program is waiting for
input. Type a line first.

A greeter that takes its name as an argument, or asks for it:

```wren
import "system/terminal" for Terminal

class Main {
  static run() {
    var args = Terminal.args()
    var name = args.count > 0 ? args[0] : null
    if (name == null) {
      Terminal.write("Your name? ")
      name = Terminal.readLine()
    }
    if (name == null || name.trim() == "") name = "world"
    System.print("Hello, %(name)!")
  }
}
```

and its tests:

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake

Testie.test("Greeter") {|it|
  it.should("ask for a name and greet it") {
    var terminal = TestRun.terminal()
    Expect.value(terminal.output).toEqual("Your name? ")
    terminal.type("Ada")
    Expect.value(terminal.output).toEqual("Your name? Hello, Ada!\n")
    Expect.value(terminal.exitCode).toEqual(0)
  }
  it.should("greet the world when no name is given") {
    var terminal = TestRun.terminal()
    terminal.close()
    Expect.value(terminal.output.endsWith("Hello, world!\n")).toBe(true)
  }
  it.should("take the name from its arguments without asking") {
    Fake.terminal.setArgs(["Grace"])
    var terminal = TestRun.terminal()
    Expect.value(terminal.ended).toBe(true)
    Expect.value(terminal.output).toEqual("Hello, Grace!\n")
  }
}
```

### Snapshots

A snapshot test compares a picture with one the project keeps:

- **`Snapshot.of(form.paint("board")).matches("opening")`** draws the
  Canvas's frame at 1×, in the light theme, and compares it with the
  project's snapshot `opening`. The first time there is none: the picture is
  stored and the test shows **New snapshot**. After that, a picture that
  differs fails the test and waits for review.
- **`Snapshot.of(form)`** is not a screenshot. It draws the form's
  BackColor (or the window colour), then each shown Canvas's Paint and each
  Shape in its place, and nothing else. Labels, buttons, text fields, lists
  and every other ordinary control are not drawn; nor are controls a Row or
  Column lays out or a container holds in a pane, the parts inside a
  UserControl, or controls the program makes while it runs. A form with no
  Canvas or Shape to draw is refused, so a snapshot never passes on a blank
  picture: snapshot the Canvas instead, and check other controls by reading
  them (`form["label1"].text`).
- **Where they live.** A snapshot is the project resource
  `snapshots/<name>.png` (the name is a file name: no `/`), saved with the
  project and listed in the Project Explorer's own **Snapshots** folder.
  Make App leaves them out of the app.
- **Review.** Select a test with a new or different snapshot in the Tests
  panel and its picture shows under the test's details, in five views:
  **Side by side** (the stored picture, the new one and their difference),
  **Difference** (the changed pixels over the stored picture), **Onion skin**
  (one over the other, with an Opacity slider), **Swipe** (a Divider between
  them) and **Zoom** (both pictures magnified, with the pixel under the
  pointer read out from each). **Previous Change** and **Next Change** step
  through the changed areas. **Accept** keeps the new picture as the
  snapshot (for a new one the button says **Keep**); **Reject** throws it
  away — a rejected new snapshot is removed and the test fails. **Accept All
  Snapshots** on the panel's toolbar accepts every one the latest run left.
  When a run ends with nothing selected, the first test with a snapshot to
  review is selected for you.

### Running tests

- **Run Tests** in the title palette (`Ctrl/⌘-;`) runs every test file;
  **Run Tests in File** runs the one whose Code tab is in front.
- A test file's Code tab has a **▶** in the gutter beside each suite,
  section and test, coloured by its last result. Click it for **Run** or
  **Debug** of just that part.
- **The Tests panel** comes to the front when a run starts. Its table lists
  every test with its status, name, file and time, in the order the test
  files declare them; click a column's header to sort by it (by Status,
  failures come first). Select a test to see beside it its failure (the
  message, expected and received values, the Wren stack and **Go to line**),
  its snapshots, and its own **Output**: what the test and the program it
  drove printed, in the order they printed it, the program's lines marked
  `program:`. Double-click a row to go to its failure
  (or the test); right-click it for **Run**, **Debug** and **Go to Test**.
  The toolbar has **Run All Tests**, **Rerun Failed** (just the tests that
  failed last), **Stop** and a filter field; the status bar sums the run up.
  A failure also marks its line in the test file.
- **The panel's ⋯ menu** has **Run tests on save**: then every Save Now
  (`Ctrl/⌘-S`) runs the tests quietly — the panels stay where they are, and
  Output gets the results after a separator line. Wrench remembers the
  choice for each project; tests that may not start yet are left out, and
  Output says so. **Show Details** hides or shows the detail pane.
- **Output** logs each run: a line per result and a summary. A run clears
  Output first, unless a program is running, when a separator marks where
  the tests begin.
- **One run at a time.** Tests run while the program runs, but only one test
  run goes at once on the desktop: a run started in another Wrench window
  waits ("Waiting for another test run…") until the first ends.

### Debugging tests

**Debug** (on a ▶'s menu or a Tests row's) runs that test under the
debugger, and the program it drives too. A breakpoint in the test file
stops there, in break mode as in Debugging: Locals, Call Stack and Watches
show it, and the steps work. A failing check stops too, asking End, Debug or
Continue first.

A breakpoint in a form's or module's code stops when the test makes it run:
`TestRun.start()` running `Form_Load`, a `form.click("go")` that reaches
`go_Click`, a `Fake.clock.advance` that fires a timer. Breakpoints you set
while the test is stopped count too, even in a `Form_Load` the next line
starts. An error in that code stops as well, with the same End, Debug or
Continue sheet as a Run's. After Continue, the call that ran it
(`TestRun.start()`, `form.click`, `Fake.clock.advance`) fails the test with
that error and does not stop again; a test that catches the failure with
`Fiber.try` and then fails some other way stops there as usual. Locals and Watches read the program then, and the
Call Stack shows the program's frames with one last row for the test
waiting on it (`ScoreTest: A › one (waiting on the program)`). That row
cannot be selected: while the test waits inside a driver call its own
frames and variables are not available.

The steps cross between the test and the program as one program would:

- **Step Into** on a test line that drives the program (`TestRun.start()`,
  `form.click("go")`, `form.type(…)`, `Fake.clock.advance(…)`) stops at the
  first line of form or module code the call runs — `Form_Load`, the
  handler, the timer's block. A call that runs none steps to the test's next
  line, as Step Over would.
- **Step Over** a driver call runs the code it reaches without stopping,
  unless a breakpoint there stops it.
- In the program's code, Step Over, Into and Out work as in a Run. Whichever
  step leaves the program's code — past the end of the handler, or **Step
  Out** of it — goes back to the test and stops on the line after the
  driver call, however the test got there (Step Into, Step Over, Step Out,
  a breakpoint or Continue). When the call is inside a helper method of the
  test file, that is the helper's next line.
- **Continue** in the program continues the test too, up to its next
  breakpoint — one on the line after the driver call included.
- **Break** stops the test at its next line, not the program; stepping and
  continuing in the program meanwhile keep that stop.

Run To Cursor and Set Next Statement are not available while a test is
being debugged (Output says so). The time limits wait while anything is
stopped, and **End** ends it.

A window debugs one thing at a time: Debug is not available while the
program runs, and Start is not available while a test is being debugged.
End the one first.

### A tested sample: Reversi

The Reversi sample ships with its tests. Its test file reads the score,
counts the discs the board drew, clicks a square, lets White's 350 ms pause
pass, and compares the opening board with its snapshot `opening`, kept in
the project as `snapshots/opening.png`:

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Snapshot

Testie.test("Reversi") {|it|
  it.should("open with two discs each, drawn as circles") {
    var form = TestRun.start()
    Expect.value(form["scoreText"].text).toEqual("Black 2    White 2")
    var frame = form.paint("board")
    Expect.value(frame.circles.where {|c| c.radius > 10 }.count).toEqual(4)
  }
  it.should("flip a disc, then let White answer after its pause") {
    var form = TestRun.start()
    form.pointer("board", "down", 140, 100)
    Expect.value(form["scoreText"].text).toEqual("Black 4    White 1")
    Expect.value(form["statusText"].text).toEqual("White thinking...")
    form.advance(350)
    Expect.value(form["statusText"].text).toEqual("Black to move")
  }
  it.should("draw the opening board") {
    Snapshot.of(TestRun.start().paint("board")).matches("opening")
  }
}
```

Open the sample, press `Ctrl/⌘-;`, and all three pass.

## Data binding

A property can follow a value instead of holding one. Select a control,
right-click a row in Properties and pick **Bind to…** to choose what it
follows by clicking (the binding editor below), or type `=` in the row's
value, or pick **Set Expression…** (**Edit Expression…** once it is bound):
the row takes a Wren expression in the form's scope — `left.value < todos.value.count`,
`rolodex.selection.value.name` — and shows it as `← formula`. While the
program runs the row re-reads its formula whenever anything it read
changes (a cell, a Store, another bound row); nothing in the handlers
pushes values around. A row whose control can write back (an Input's
Value, a Checkbox's Checked, a Slider's Value) can be **two-way** (tick
**Link (two-way)** in the popover; the row then shows `↔`): typing or
ticking writes the cell the formula names. Every row but (Name), Tab Index and the design-only flags
binds. A formula is checked as code is: a name the form does not have, a
type the row cannot take, and a cycle (`a` reads `b` reads `a`) show in
Problems before you run.

The binding editor offers **Source and transform**: choose a **Source
object** from the form's controls, components or current repeater item,
then what it holds. A component can be the source itself — a Store for a
list's Items, a Signal for its value — and a level below it, a **Field**,
steps through a cell into a record's fields, so a detail field bound to the
picked contact's name is `contacts` ▸ `selection` ▸ `name`
(`contacts.selection.value.name`), picked rather than typed. The picker
knows what the row takes: an **Items** row a list, a **Selected** row a
writable cell holding the list's item, any other row its own type. What
fits comes first and is what an object's pick starts on; the rest is
dimmed but can still be chosen (a transform may make it fit), and `›`
marks a choice with a fit below it. Turn on **Transform value** to apply
an expression such as `value * 2` or `"%(value) items"`; `value` is the
selected source's current value. Transforms are one-way; a direct binding
to a writable cell can be two-way (**Link (two-way)**; a Selected row
starts linked and offers no transform).

Choose **Custom expression** for a formula involving several sources or
other Wren code. Existing custom expressions open in that mode unchanged.
Bindings made with the picker reopen with their source and transform
selected. **OK** saves, **Cancel** leaves the binding unchanged, and
**Unbind** restores the property's default.

#### The design canvas shows the current value

On the Design tab a bound property paints the value it has right now, not
its formula: a Label bound to `CalcState.display` reads `0`, and a key bound
to `pending == "+"` looks selected when `pending` starts as `"+"`.
Properties still shows the formula, and the preview never changes the
form.

To get the values, Wrench briefly boots a private copy of the project in
the background after you stop editing: every module's top-level code, the
form's components and its bindings. It does not run Load, show the form or
call any handler, and it is discarded as soon as the values are read. A
Repeater builds only a few sample rows there, however long its list is.

The copy runs on stand-ins, not on your desktop. The common services
(files, clipboard, dialogs, timers and the clock, audio, Http, mail,
Nostr, chat, rooms, YoreLink, packages, sync, sharing, identity, printing
and scripted apps) answer from stand-ins that start empty; every other
desktop service is refused. Nothing changes your real files, network,
settings or other windows (picture and folder widgets may still read real
files, read only). A call that is refused, or that a stand-in does not
answer, fails the preview ("not available in a design preview" or "has no
stand-in") and the canvas keeps its last values. Computing for longer than
half a second is stopped, and so is a preview that takes longer than three
seconds in all once it is under way, whatever it is waiting on. Any error
is reported once on a "Design preview" line in
Output, naming the binding when a formula failed; fix the code and the
values return. Previews pause while the program is running.

### Components (the tray)

The strip under the form holds the form's **components** — objects it
owns that are not controls: Toolbox ▸ Components adds one, a chip shows
it, Properties edits it, F2 renames it, Delete removes it, and code reaches
it by name like a control. A **Signal** is a cell: `Value` is what it
starts as, `Type` what it holds (`List(of Todo)`), and code reads
`todos.value` and writes `todos.set(…)`. A **Computed** is a formula over
other values (`todos.value.count`), read with `.value`, never set. A
**Timer** ticks (Interval, Enabled; its Tick is an event in Properties). A
**Store** and a **Share** are below. Components are made when the form
loads, in the strip's order, before Load runs, and let go when it unloads:
newest first, each the way its kind lets go (a Timer is cancelled, a Store
writes its pending save, a Share leaves its session). From the moment the
form starts unloading until its components are gone, none of them raises an
event to the form — a Timer due during the Store's last save does not tick.

### Records

A **Record** (Project Explorer ▸ Records ▸ Add Record) is a class the
project generates: `Contact` with fields `name as String` and
`email as String = ""`, each field a cell (`contact.name.value`,
`contact.name.set("Ada")`), `Contact.new(name)` taking the required
fields, `data` the plain shape and `Contact.from(data)` back, and
**rules** — `when ⇒ message` lines such as `email.value.contains("@") ⇒ An email needs an @.` —
that `problems` lists and `valid` sums up.

### ListView

A **ListView** (Toolbox ▸ Lists) is the list to reach for. Bind its
**Items** to a list, a cell holding one or a Store, and link **Selected**
two ways to a cell (a Store's `selection`): picking a row writes the cell,
setting the cell picks the row. Items is the only way to fill one: a
fixed list is a formula holding a list literal (`["Small", "Medium",
"Large"]`), and two equal texts are two rows. With nothing inside it, each
row shows its item's text (a Record's is its fields; give it a row template
for anything else). Drop controls into it to make the row template, exactly as in a
Repeater below: each row is drawn as you placed it, with the list's hover
and pick. **ItemDoubleClick** comes with a double-click or Enter on the
picked row; read the Selected cell for its item. None of this needs code.

### Select

A **Select** (Toolbox ▸ Lists) is a drop-down list filled exactly as a
ListView is: bind its **Items** to a list, a cell holding one or a Store
(a fixed list is a list literal, `["Small", "Medium", "Large"]`), and link
**Selected** two ways to a cell. With nothing inside it, each row of the
open list shows its item's text; drop controls into it to make the row
template (a Text bound to `item.name`, say). Closed, it shows the picked
item's row — its text, or the template as you placed it — and nothing
while no item is picked. **Change** comes when the user picks a row; read
`selectedItem`, or the Selected cell, for its item. None of this needs code.

### Repeater

A **Repeater** (Toolbox ▸ Lists) repeats a row of controls once per item
of its **Items** formula — a list, a cell holding one, a Store, a query.
Drop controls into it to make the row template; in the designer it
sketches **Rows** copies. Inside a row's formulas `item` is the item and
`index` its place (`Text ← item.text`, `Checked ↔ item.done`), and a row
control's handler gets them after the event: `removeClick(e, item, index)`.
Rows are kept by their item's identity, so changing one item never
rebuilds the others. **Selectable** rows and **Selected** (a cell the
selected item is written to) make it a list box.

### DataTable

A **DataTable** (Toolbox ▸ Lists) can be built in the designer. Select it and
choose **Edit Columns and Rows…** in Properties. Add columns, set their
headers, widths, alignment and sorting, and move them with the arrow buttons.
For a table of fixed values, leave **Source** at **Static rows** and add rows
in the same editor. Set **Cells** to Number for columns that should sort
numerically.

For records, set **Source** to **Items binding**, then bind the DataTable's
**Items** row in Properties to a list, Signal, Computed or Store. In each
column enter a **Cell formula** such as `item.name.value`; it can read `item`
and `index` and updates when its dependencies change. **Sort by** can use a different value
from the displayed cell, for example a numeric size behind formatted text.
Bind **Selected** to a cell (Bind to… offers the cells that hold an item) if
clicking a row should write the selected item: it is linked both ways, so
setting the cell picks the row. Records keep their row identity as Items
changes or the user sorts the table. In code the same table fills with
`people.items(contacts.items) {|c| {"cells": [c.name.value]} }`, and `selectedItem`
is the picked row's item. **Remember layout as** gives the table a key for
saving column order, widths and sort choice across runs.

If the data already lives in a **Store** component, select the DataTable and
click **Connect Store…**. Pick the Store: Wrench creates a column for each of
its Record's fields and binds **Items** and **Selected** to the Store in one
undoable step. **Edit Default Data…** opens the same starting-data editor used
by the Store component. You can still adjust the table columns separately;
connect to the same Store again after changing the Record's fields to refresh
the columns while keeping settings for fields that remain.

### Store

A **Store** component keeps records of one of the project's Records
(**Of**: `Contact`) as a live list: `items` (a Repeater's Items, a
formula's `items.value`), `count`, `selection` (a cell: link a list's
Selected to it and bind detail fields to `store.selection.value.name`),
`where` and `sortBy` queries, `find`. `add`, `insert`, `remove`, `move`,
`clear` and a cell written inside a record are each one step of the
running form's **History** (Undo, Redo and the History panel are in the
run window's title palette; `transact(label) { … }` makes several one).
**Persist** names a file: the Store reads it as it loads, saves after
each change, and reloads when another program writes it. A name with no
leading `/` (`Favorites.json`) is a file in the program's own data folder:
an app's (`Files.appDataFolder` of its app id), or, for a run in Wrench, a
folder named after the project in the scripting service's data folder.

### Sharing a Store (Share)

A **Share** component is a YoreLink session the form hosts when it loads
(**Session** names it) or joins when its **Invite** row holds an invite.
A Store whose **Share** row names it mirrors its records through the
session: everyone holds the same records, a tick here lands there, and
undo takes back only your own changes. The running form's title palette
has **Share…**, the YoreLink sheet with the invite (Copy link) and who is
here; formulas follow the Share's cells — `share.state.value`,
`share.memberCount`, `share.canEdit.value`. The user is asked once whether
the program may share as them.

### Cords

Open **View ▸ Bindings** (or **Panels ▸ Bindings**) for a live list of the
current form's property bindings, computed formulas and table-column
expressions. Each row shows its target and formula; **↔** marks a two-way
binding. Select a row to reveal its control or component in Properties.
The list includes formulas that have no drawable source wire and updates
as you edit or switch forms.

Select a control or a chip and its bindings draw as **cords** — ropes from
the bound control to each value its formula reads, labelled `Text ← left`
or `Checked ↔ item.done`; hold **Alt** or turn on View ▸ **Show Bindings**
(Ctrl+Alt+B, or the status bar's link toggle) to see them all. They sag
and swing as you drag a control, settle, and sleep; a red cord is on a
cycle, an amber one failed in the last run, and a pulse runs along a cord
each time the run pushes its value. Click a label to select its binding,
double-click it to edit the formula, press Delete to unbind. **Connect by
dragging:** Ctrl-drag (or right-drag) from a control or a chip to another
control pulls a rope; the controls it could bind to ring; drop and pick a
binding from the list (`Text ← rolodex.state`, `Items ← todos`), or
**Other formula…** to write one; a cord's ends are grips that rebind it.

## Drag and drop

Three properties turn it on: **Draggable** — the user can drag the control
— **Allow Drop** — things can be dropped on it (the form has AllowDrop
too) — and **Drop Filter**, what it takes: **Any**, **Widgets** (a dragged
control) or **Files** (from Filer). A drag carries the dragged control's
**dragData** (null unless code sets it); the target sees the control itself
as `e.dragSource`. With two ListViews whose **Items** are the tray Signals
`fruitItems` and `basketItems`, and `fruit`'s DragStart and DragEnd and
`basket`'s Drop wired in their Events:

```wren
import "gui/toolkit" for DragStartSample, DropSample, DragEndSample
import "gui/lists" for ListView

fruitDragStart(e as DragStartSample(of ListView)) {
  if (fruit.selectedItem == null) return e.preventDefault()
  fruit.dragData = fruit.selectedItem
}
basketDrop(e as DropSample(of ListView)) {
  if (e.data is String) basketItems.value = basketItems.value + [e.data]
}
fruitDragEnd(e as DragEndSample(of ListView)) {
  if (!e.dropped) return
  var rest = fruitItems.value.toList
  rest.removeAt(fruit.selectedIndex)
  fruitItems.value = rest
}
```

- A press on a Draggable control drags once it moves a few pixels, so a
  plain click stays a click. A dashed outline of the control follows the
  pointer: accent while it is over something that takes it, dim otherwise.
  Mouse events stop while it drags. (A Draggable ListView picks the row you
  press, so the item a drag starts on is `selectedItem` in DragStart.)
- The **target** is the innermost control under the pointer whose Allow
  Drop is on and whose Drop Filter takes the drag, else the form if its own
  AllowDrop is on. The properties decide it at once — no code is asked — so
  the outline is right from the first pixel.
- Every handler gets its event's value `e` (**DragStartSample**,
  **DragOverSample**, **DropSample**, **DragEndSample**), and `e.source`
  is the control or form the event is on — so one helper can serve several
  controls. `e.x`/`e.y` are pixels from its top-left.
- **DragStart(e)** on the dragged control: set its `dragData`;
  `e.preventDefault()` does not drag after all.
- **DragOver(e)** on the target, for feedback: `e.state` is `"enter"`,
  `"over"` or `"leave"`, with `e.dragSource` and `e.data`. Highlight the
  target here; it cannot refuse the drag.
- **Drop(e)** on the target when the button comes up over it: `e.data`,
  `e.dragSource`, `e.paths`. **Drop decides** what a drop means — take it,
  or ignore what it does not want.
- **DragEnd(e)** on the dragged control, always last: `e.dropped` says
  whether it landed on a target and `e.target` which — the place to remove
  what moved (if the Drop took it).
- A drag stays on its own form: a control on another form is not a target.
- The same events are `on<Event>` blocks on any widget made in code
  (`list.onDrop {|e| … }`).

**Files from Filer.** Drag files from Filer onto a control or form that
takes files while the program runs and it gets **Drop(e)** with `e.paths`,
the list of their full paths (empty for a control's drag, and `e.dragSource`
null for files). Wired to the form's Drop, with the `dropped` list's
**Items** the tray Signal `droppedPaths`:

```wren
import "gui/toolkit" for DropSample

formDrop(e as DropSample) {
  droppedPaths.value = droppedPaths.value + e.paths
}
```

A file drag has no DragOver (the browser asks at once whether a place takes
files): Allow Drop and Drop Filter alone decide. Files dragged in from
outside the browser are not taken (they have no path here yet).

The **Drag and Drop** sample shows all of it: two lists that trade fruit, a
note to drag around the form, and a list of dropped files.

## Printing

- **Print…** (Ctrl/⌘+P, or the title palette)
  prints, for the **Range** **Current Module** (the form in front, or the
  module whose code is in front) or the whole **Project** (every form, then
  every module's code), any of **Window Image** (the form in its window frame, as the
  designer draws it but without the grid or handles), **Code** (the form's
  code, as typed, in a monospace font that wraps at the page edge) and
  **Window As Text** (every control's position and the properties you
  changed). Each part starts on a new page; all of it is one print job.
- **Print Setup…** in the title palette picks the page: **Portrait** or
  **Landscape**, and **Normal**, **Narrow** or no margins. It applies to
  everything Wrench prints, in every window. Paper size is chosen in the
  browser's print dialog.
- Printouts are always dark on white, whatever the desktop's theme.
- From code, `this.print()` prints the running form's client area as it
  looks at that moment — typed text and all — on Print Setup's page (each
  form window's page setup; `this.print({"orientation": "landscape"})`
  overrides it).
- A **PrintDocument** is built in code, then **`Printer.print(doc)`** sends
  it in one go (both are `import "gui/printer" for Printer, PrintDocument`):

  ```wren
  import "gui/printer" for Printer, PrintDocument
  import "std/font" for Font

  var doc = PrintDocument.new()
  doc.font = Font.new("", 24).withBold(true)
  doc.line("Shopping List")
  doc.font = Font.new("", 14)
  doc.line("Milk")
  doc.pageBreak()
  doc.line("Page %(doc.pageCount)")
  Printer.print(doc)
  ```

  Each `line(text)` is one line (a `\n` inside starts another; `line()` is
  a blank line) in the [Font](help://ref:std/font:Font) `doc.font` held
  when it was added (the same faces as the Font property; `"code"` is
  monospace). `pageBreak()` starts the next page and `pageCount` counts
  them. `Printer.print(doc, {"orientation": "landscape", "margin":
  "narrow"})` overrides Print Setup's page. A document with nothing on it
  prints nothing.

## Keys, focus and Tab order

- A **&** in a control's text makes the next letter an access key: `&Save` shows
  the S underlined, and Alt+S clicks the button. On a Label it moves the
  focus to the control the Label names with `labelFor` (turn **Use
  Mnemonic** off to show `&` as written). `&&` is a plain `&`.
- A Button with **Default** is clicked by Enter (unless another button has
  the focus, or the caret is in a multi-line box); one with **Cancel** is
  clicked by Escape.
- **Tab Order** (on the Design tab's toolbar) shows each control's
  place in the Tab order; click the controls in the order Tab should visit
  them, then press Escape. Setting **TabIndex** in Properties renumbers the
  rest, as VB6 does. The running form starts with the focus on the first
  control that can take it.

## Where to look things up

Typing `input1.` lists what code can use there, with a line of help, and
hovering a name in the code describes it (see Code). The Outline lists
your own classes and methods.

Every class is in Help too, in the API Reference: each control is a
toolkit class ([gui/toolkit](help://ref:gui/toolkit)) with its properties,
methods and events, a command is a [Command](help://ref:gui/commands:Command), a menu is a [Menu](help://ref:gui/toolkit:Menu), and a
form is a [Window](help://ref:gui/toolkit:Window). The events' values (`e` in a
handler) are there too: a click's [PressSample](help://ref:gui/toolkit:PressSample),
a key's [KeySample](help://ref:gui/toolkit:KeySample). New to
Wren itself? Start with the [Wren section](help://wren) — its
[Language Guide](help://wren:guide:syntax) covers classes, methods, strings
and the rest of the language your handlers are written in.

## Drawing

A **Canvas** draws what code tells it to, in its **Paint** event. A
**Shape** is a figure that needs no code: a rectangle, square, oval or
circle (rounded ones too) with a fill and an outline, or a line across its
box (**Figure**: Horizontal Line, Vertical Line, Diagonal Down, Diagonal
Up). An **Image** shows a picture file.

- `Date.now()` reads the local date and time (`hour`, `minute`, `second`,
  `year`, `month`, `day`, `weekday`).

### Canvas

A **Canvas** paints its whole picture in its **Paint** event, with the
event's `painter` (import what you draw with from `gui/drawing`). With
`canvas1`'s Paint wired to `canvas1Paint`:

```wren
import "gui/toolkit" for Window
import "gui/drawing" for Paint, Bounds, Border
import "gui/pictures" for CanvasPaintEvent, Canvas
import "std/color" for Color

class Form1 is Window {
  canvas1Paint(e as CanvasPaintEvent(of Canvas)) {
    var p = e.painter
    p.clear(Color.window)
    p.drawCircle(p.width / 2, p.height / 2, 30, Paint.new().color(Color.accent))
    p.drawQuad(Bounds.new(8, 8, 120, 28), 6, Color.button, Border.new(1, Color.accent))
  }
}
```

- The painter draws shapes (`drawRect`, `drawRoundRect`, `drawCircle`,
  `drawOval`, `drawArc`, `drawLine`, `drawPoints`, `drawPath`, `drawText`,
  `drawImage`), and `drawQuad` — a rounded box with a fill and a border in
  one call. `save`/`restore`, `translate`/`rotate`/`scale`, clips and
  `saveLayer` apply to what follows. A **Paint** is a value: colour or
  gradient, fill or stroke, width, dashes (`Dash`), a blur (`Blur`) or a
  shadow (`Shadow`), a blend mode. A **Path** is built with `moveTo`,
  `lineTo`, curves and shapes, and freezes the first time it is drawn.
- Paint comes when the canvas first shows, when it is resized, when the
  desktop's theme or accent changes, and on `refresh()`. Set **Animate**
  (or `canvas1.animate = true`) and it comes every display frame, each one
  after an **Update** event: change your state in Update (`e.elapsed` is
  the seconds since the last one) and only draw it in Paint, so a repaint
  the desktop asks for never moves anything. A window nobody can see stops
  animating.
- The drawing happens in the program's own thread, so thousands of shapes
  a frame are cheap; a painter is only good during its Paint event.
- Theme colours (`Color.accent`) are painted in the desktop's colours of
  the moment, and a theme change repaints them.

## Make App

**Make App…** (the toolbar's box button, or the title palette) turns the project into an app of
its own: it launches from the Start menu straight into its startup form, with
no Wrench window, no debugger and its own taskbar button, and quits when its
last form closes.

- **Name** is the app's name in the Start menu (and its file name). It can't
  be the name of another app.
- **Icon** is the app's icon in the Start menu, the taskbar and Filer.
- **Show in**: **Start menu** lists the app in its category; **Desktop
  shortcut** puts an icon on the desktop.
- **Make App** installs a read-only `.wap` copy under `/Apps`. The editable
  project stays in Home. Later edits to that project reach the app when you
  choose **Update**. **Uninstall** removes the installed copy and keeps the
  project.
- On Yore for Linux the app is a program of its own in your Start menu, and in
  any other desktop's. Wallpapers and screen savers cannot be made there.
- In Filer, double-click the `.wap` to launch it. Right-click for **Launch
  App**, **Open With ▸ Wrench**, or **Open With ▸ Text** for its raw YAML.
- Shared libraries are read from their Wrench files when the app starts
  (see Libraries).
- In a windowed app, `System.print` goes nowhere. A run-time error offers
  **End** or **Continue** (no Debug). A project that doesn't compile says why
  and doesn't open.

### What the app does for the desktop

**Project Preferences ▸ Run Targets** chooses how each form or `Main.run()` launches.
**Manifest** controls its files, URL scheme and lifecycle. The installed
Wrap's YAML contains the selected target and manifest:

- **Run mode**: **Window** shows forms or code-built windows. Games use this
  mode too; choose **Games** under **Listed in** to put one in the Start menu's
  Games folder. **Terminal** projects run inside Wrench and cannot yet be
  installed as Wrap apps.
  A **Wallpaper** or **Screensaver** shows its startup form on the
  whole desktop too, behind the windows or as the screensaver. The form is
  sized to the desktop, so give its Canvas **Width Sizing** and **Height
  Sizing** of Fill. The toolbar's **Run target** list chooses what **Start**
  (F5) runs; **Default** uses the target marked as default in Run Targets.
  **Preview Run Target** runs the selected target in its chosen mode.
  A wallpaper or screensaver form with no **BackColor** of its own lets the
  desktop show through where it draws nothing. `Screen.cell()` is the size
  of the desktop's grid and `Screen.obstacles()` the rectangles of the
  windows, taskbar and icons standing on it (`import "system/screen" for
  Screen`), for a wallpaper that draws around them. The samples are
  **Serpent** (an interactive wallpaper), **Tetris** (a windowed game),
  **Life** (a wallpaper) and **Warp**
  (a screensaver).
- **Run targets**: add targets in Run Targets to choose different startup
  forms or `Main.run()`, run modes and listings for one project. Select a target
  and click **Set Default** to choose what Start runs. A project needs a Run
  Target before it can start. **Serpent** has a wallpaper
  toy and a hidden windowed app. Each target's
  **Preview Run Target** toolbar button runs that target. The project
  panel marks the form used by each target; click a marker to preview it.
  A wallpaper form is shown without a titlebar in the designer.
- **Opens types** and **Opens files** (Manifest): file types (`memo`) and file-name
  extensions (`txt`) the app opens. Double-clicking one, or **Open With**,
  starts the app if it isn't running and hands it the file.
- **Open With only** (Manifest): extensions the app is offered for in **Open
  With** while another app stays their default.
- **File actions** (Manifest): rows in the right-click menu of matching files,
  chosen by extension, file type or folder. `Program.onFileAction {|e| … }`
  hears `e.action` (the row's ID) and `e.path`. See File actions, below.
- **Credits** (Manifest): the components the app stands on, for its About
  dialog. Pick one the desktop ships, or **Add Other** and write its name,
  license and address.
- **URL scheme**: `memo` makes `memo:anything` (typed in Run, clicked in a
  mail) reach the app.
- **New menu**: rows for the desktop's **New ▸** menu. Each makes an empty
  file of its type, which the app then opens.
- **Disc packages**: packages the app needs, so Packages lists
  them under it. `Program.disc("id")` installs and mounts one.
- **Close to tray**: while the program has an icon in the tray
  (`import "system/tray" for Tray`), a form's close box hides it instead of
  closing it, and the app keeps running. Launching it again shows its forms.
  A tray icon with a `menu` opens it on a right-click; give it a Quit item
  that calls `Program.end()`.

The program hears these through `Program` (`import "system/program" for
Program`), usually from its startup form's Load handler. The file or URL
that launched the app arrives as soon as the program listens:

```wren
import "gui/toolkit" for Window, WindowLoadEvent
import "gui/toolkit" for Menu
import "system/program" for Program
import "system/tray" for Tray

class Memos is Window {
  formLoad(e as WindowLoadEvent) {
    Program.onOpen {|e|
      for (path in e.paths) open(path)
    }
    Program.onUrl {|e|
      if (e.rest == "new") newMemo()
    }
    Program.onLaunch { show() }   // launched again while it runs
    var menu = Menu.new()
      .add(Menu.new("New Memo").onClick {|m| newMemo() })
      .add(Menu.new("Quit").onClick {|m| Program.end() })
    Tray.add({"id": "main", "icon": "px-note", "label": "Memos", "menu": menu})
  }
  open(path) { this.title = path }
  newMemo() { this.title = "New memo" }
}
```

### File actions

A file action chosen while the app is not running starts it, startup form and
all, and the action waits until the program listens. With **Run in the
background** checked, the app starts with no window: its startup form is not
shown, and a document app opens nothing. Listen in a module, outside its
classes. That code runs as the program loads:

```wren
import "system/program" for Program
import "system/files" for Files

Program.onFileAction {|e|
  if (e.action == "count") {
    System.print("%(Files.readText(e.path).count) characters")
  }
}
```

The app ends when the handler is done, or when the last window it opened is
closed. Launching the app while it works shows its startup form as usual. An
action nothing listens for is an error that says so.

### Verbs and events

**Project Preferences ▸ Scripting** declares what other programs may ask the
made app (**Verbs**) and the topics it sends (**Events**). Arguments and
payloads are written `name: type` (`text: string, count: int`).

- A verb runs the static method of the same name on a module's
  `class Verbs`, with the arguments as a Map, between the app's events; what
  it returns is the answer. `Apps.tell("droplet:Memo Pad", "newMemo",
  {"text": "Buy milk"})` reaches it from any script, and so does the app's
  class, `MemoPad.newMemo({"text": "Buy milk"})` (`import "apps" for
  MemoPad`). The app starts first if it isn't running. A declared verb with
  no `Verbs` method is marked in the code as you type.
- An event's topic is the app's class, lowercase, then its name
  (`memopad.made`). Only the app may send it, with `Bus.emit`; its payload
  must hold what the declaration says. Any script can `Bus.on` it.

```wren
import "system/scripting/bus" for Bus

class Verbs {
  static newMemo(args) {
    Bus.emit("memopad.made", {"count": 1})
    return 1
  }
}
```

### Document apps

**Project Preferences ▸ Document** makes the project a document app: its
**Document form** is one file's window. The app opens a copy of that form
for each file, and the desktop does the rest, as it does for Text or Page:
drafts, **Save…** and rename from the title palette, recent files, the edited
mark and the "Save this draft?" prompt.

- The form reads its file as `this.document`. `document.value` is the
  file's content: its text, or a Map or List when **Content** is "A Map or
  List". `document.set(value, "Typing")` replaces it, marks the file
  edited and saves it once typing pauses.
- `document.onChange {|e| … }` hears every change. `e.local` is false for
  content that came from elsewhere, which the form should show.
- `document.path`, `document.name`, `document.isDraft` and `document.edited`
  describe the file; `document.onPathChange` hears it being renamed or moved.
- When the app starts it reopens the drafts it left, or makes a new one. A
  file of its **File type** opens with it (the app claims that type), each in
  its own window; opening one that is already open brings its window forward.
- **Folder name** names `Library/<name>/Drafts`, where new files wait,
  and `Documents/<name>`, where Save… keeps them.
- **A file it only shows.** With **Content** set to that, the app is a
  viewer: it never makes or writes a file, so it has no drafts, Undo,
  History, Revert or Export and no File type. Its files are the extensions in
  Manifest's **Opens files** and **Open With only**. `document.value` is null;
  the form reads the file itself by `document.path`. The window's title is the
  file's name and follows a rename. Launched with no file, the app shows the
  Open dialog, and Cancel ends it.
- The form's own title list appears in the document's title palette.
- Closing a document window runs the form's close handlers as usual.
  Closing an untouched draft deletes it; closing an edited draft asks first.
- **Undo and History are the document's.** Every `document.set(value,
  label)` is one step named `label`; sets with the same label in quick
  succession ("Typing") are one step. The title palette's Undo, Redo and
  History, and Ctrl+Z outside a text box, put an earlier value back, which
  the form hears through `onChange` (local false). **Revert to** brings back
  a saved version the same way, as a step Undo can take back.
- **Export** in Project Preferences ▸ Document lists the formats the title
  palette's Export offers. A class `Exports` answers each: `static html(value)`
  returns the file's text. A text document is its own plain text, Markdown
  and PDF; a PDF lays out `Exports.pdf`'s text, else `Exports.txt`'s.
  A format nothing answers is a problem in the Problems panel.
- **YoreLink** in Project Preferences ▸ Document lets people share a
  document live: **YoreLink…** in its title palette (or `document.share()`)
  hosts a session and shows the invite, a `<scheme>:join?…` link in the
  app's own **URL scheme** (Manifest, which sharing needs). Whoever opens
  it in the made app is asked whether to join, and then gets a window of
  the document form showing the same
  document, read-only until your copy is connected; every `document.set`
  reaches everyone, and the form hears the others' changes through
  `onChange` (local false). The host keeps the file and saves what anyone
  types. Undo and Revert are off while it is shared. **Stop YoreLink** (or
  `document.stopSharing()`) ends it.
- `document.sharing`, `document.editable` and `document.shareState` say
  where the sharing is, and `document.onShareChange {|e| … }` hears it
  change — a form turns its editing off while `e.editable` is false. A
  **ShareStatus** chip (Toolbox ▸ Status) given the document
  (`shareChip.document(document)`) shows who is here; a click opens the
  share sheet.

```wren
import "gui/toolkit" for Window

class Jot is Window {
  formLoad(e) {
    body.value = document.value
    document.onChange {|change|
      if (!change.local) body.value = change.value
    }
  }
  bodyInput(e) { document.set(body.value, "Typing") }
}

class Exports {
  static html(value) { "<pre>%(value)</pre>" }
}
```

## New Project

The desktop's document dialog is Wrench's New Project dialog. It opens on
**New** when you launch Wrench with no drafts to bring back (or while
projects are already open), and from **New…** in the title palette; **Open…**
opens it on **Recent** (or **Existing** when there are none). Its tabs:

- **New** — **Blank Project**: no forms or modules; **Form App**: one empty
  form; **Code Only**: no forms, a `Main` module whose `run()` builds its
  window in code; **Terminal App**: no forms, with line input and output
  attached to Terminal; **Document App**: a text editor with Save, drafts,
  and one window per document.
- **Installed Apps** — Wrench apps under `/Apps`. Opening a bundled app asks
  you to save an editable copy in Home. Opening one you made returns to its
  Home project.
- **Existing** — browse for a saved project, with the file picker's places,
  path bar and views. Only `.wrench` and `.wap` files can be picked.
- **Recent** — projects you opened or saved lately.

Double-click a tile, or pick one and press **Open** or Enter; the arrow keys
move between tiles. The line under the grid says what the selected tile is.
**Help** opens this page.

Cancel at a launch leaves no window, and Wrench quits: there is never an
empty project you did not ask for. **Show the New Project dialog at startup**
in **Options** decides whether a plain launch asks at all; off, Wrench opens
a blank project straight away.

## Installed apps and libraries

Shipped Wrench apps appear under `/Apps` as `.wap` files. They launch from
Start or Filer and open for editing in the **Installed Apps** tab. Filer's
**Open With** menu also offers Text for raw YAML. A `Help.md` resource inside
the project supplies its Help page. Shared library projects live under
`Library/wrench/Libraries` or `Library/wrench/Controls`; existing files at
those paths are left alone.

### Apps

- **Address Book** combines searchable contacts, notes, validation, undo and
  persistence. Its resizable SplitView, Toolbar and StatusBar surround linked
  detail fields and a modal editor. The title palette imports/exports JSON and
  prints the contact form or a multipage directory. Opening it installs
  **Contacts Library** in `Library/wrench/Libraries` when absent.
- **Tasks (Form)** uses records, a Store and a Repeater for tasks and daily
  habits. It includes streaks, persistence, undo/redo and optional YoreLink
  sharing. **Tasks (Code)** has the same UI and features, built entirely in code.
  It builds its window in `Main.run()`, making the two projects easy to compare.
- **Hello (Terminal)** is a code-only command-line greeting in the shipped
  sample files.
- **Notes** edits plain or formatted text in one document per window, with
  drafts, saving, recents, undo, sharing and text/Markdown/HTML/PDF export.
  Its tray lists saved notes and creates more; `notes:new` and its `newNote`
  verb open new documents.
- **Sketchbook** combines freehand strokes with movable shapes and editable
  text on a resizable Artboard page. Drawing and arranging show the same
  document, with undo, sharing and SVG export.
- **Dinner Review** places Rating, Scale and slotted Card controls from
  **Review Controls**. Each Rating has independent state and raises Changed
  events. Opening it installs the pack in `Library/wrench/Controls` when absent.
- **Tic-Tac-Toe** starts with local two-player play; Host and Join share a
  board through YoreLink. Local returns to an independent board.
- **Chat Room** offers the Buzz chat service or a raw YoreNet channel in one
  UI. Changing transport and pressing Connect leaves the previous room.
- **Hello**, **Bill Splitter**, **Stopwatch** and
  **Countdown** cover input, dialogs, files, events and timers.
- **Analog Clock**, **Bouncing Shapes** and **Oscilloscope** demonstrate
  Canvas painting and animation. **Serpent** is an interactive wallpaper,
  **Life** a wallpaper, and **Warp** a screensaver.
- **20Q** and **Mines** demonstrate games; **Drag and Drop** moves
  items and accepts files; **Glyph Finder** fetches and filters a catalogue;
  **Beat Box** schedules sound.
- **Front Porch**, **Shelf** and **Desk Setup** use desktop services.
  **Hashtag Wall** and **Note to Self** use social and mail services.
- **Signature** is an add-in that modifies projects through Wrench's verbs.
  **Flashcards** is a deck editor and Slide player with PDF export.
  **Ledger** is a shared Sheet document with formulas and CSV export.

### Games

**20Q**, **Hearts**, **Mines**, **Serpent**,
**Solitaire**, **Tetris**, and **Tic-Tac-Toe** are ready-to-run games.

### Libraries

- **Contacts Library** exports reusable contact search, JSON import/export
  and directory printing. Address Book owns the records and calls the library.
- **Review Controls** exports Rating, Scale and a Card with a content slot.
  Dinner Review demonstrates all three together.

## Panels

- **Panels▾** at the right end of the status bar lists every panel — Toolbox, Outline, Project,
  Properties, Output, Immediate, Watches, Locals, Call Stack, References,
  Problems, History and Commands — with a check by each one that is open; choose
  one to show or hide it (**View** in the title palette has the same list).
  Locals and Call Stack open by themselves the first time the program stops,
  and References the first time you Find All References. Drag a panel's
  header to dock it elsewhere. **Reset Layout** (at the bottom of Panels▾)
  restores the default arrangement. The arrangement is
  remembered across sessions.

## Files

- Make a new project from the desktop **New** menu, the **New Project**
  dialog (**New…** in the title palette, or launching Wrench from
  the Start menu).
- New projects start as drafts and keep themselves around across reloads;
  rename a draft (or pick Save from the title palette) to file it under
  `Documents/Wrench`.
- The title palette (click the filename in the title bar) is Wrench's only
  command list: New…, Open, Save, rename, recent files, Revert, Debug, Format, View,
  Options, Print… and Print Setup…. Edits save automatically.

## Working together (YoreLink)

Pick **YoreLink…** in the title palette to share the project. Wrench copies
it into a shared session and shows the invite in a small sheet: **Copy
link** puts a `wrench:join?…` link on the clipboard for whoever you want
to work with, and the **YoreLink** chip in the status bar opens the sheet
again (it lists who is here). **Stop YoreLink** in the title palette, **Stop
collab** in the sheet, or closing the window ends the session.

Opening an invite gives the other person a Wrench window of their own with
the whole project in it. It is read-only until your copy of Wrench is
found and checked (the line above the designer says so); if you go away it
turns read only again. Their window has no file: your copy is the one that
is saved.

- **Everything is shared:** forms, controls, their properties, z-order and
  nesting, modules, Project Preferences and all the code. A Code tab shows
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
  - *Two renames of one control* — one name wins, and its Events wiring
    comes out clean.
  - *A container deleted while someone adds to it* — the delete wins; a
    control the other person put in it lands on the form where it was.
  - *Two new controls taking the same name on one form* — the host keeps
    one and renames the other (`button2`). On two different forms, both
    keep it: names belong to their form.
  - *Typing in the same procedure* — both people's typing is kept, letter
    by letter. Check the result: the live compile check marks anything
    that no longer makes sense.


## Teapot example

Open **Teapot** from **Installed Apps**, then choose **Start** (F4). The shaded
Utah teapot spins continuously; drag with the left mouse button to turn and
tilt it. Resizing the window resizes the view. **End** stops the program.

The form uses **MeshView**, a Wrench wrapper around the public TypeScript
control. Its `mesh(positions, normals, indices)` method accepts flat xyz
lists and triangle indices; `material(red, green, blue)`, `camera(distance)`,
`orientation(yaw, pitch)`, and `spin(radiansPerSecond)` set the view.
Coordinates are Y-up and material components range from zero to one.

The **Resources** folder contains `teapot.obj`, a Wavefront OBJ model. Double-click
it to open a shaded preview tab; drag to orbit and use **Reset View** to return
to the initial angle. **Add Resource…** imports an `.obj` file from your files.
Resources are embedded in the project, so saving, sharing, and **Make App** carry
them with the program. Removing a resource removes that embedded copy.
For a built-in Wrench app, a Markdown resource named `Help.md` supplies its
page in Help. Use **Add → Help Document** in the Project Explorer to create or
open it. The Markdown editor shows a live preview beside the text, and the
document stays inside the `.wrench` file.
Markdown resources are stored as readable `text: |` blocks in the project YAML;
binary resources still use base64.

The form loads it with `pot.obj(Program.resource("teapot.obj"))`. `Program.resource`
returns its bytes and reports an error if the name is missing. `obj(bytes)`
parses in the render worker, centers the model, and fits it to the camera. The
preview and Wrench control both wrap the same TypeScript `MeshView`.

OBJ support covers triangle and convex polygon meshes, vertex normals, relative
indices, and smoothing groups. Missing normals are computed. Texture coordinates
are accepted, but textures and MTL materials are not rendered; use `material` to
choose a color. Curves and free-form surfaces must be exported as polygon meshes.
Models are limited to 8 MiB, 65,536 rendered vertices, and 1,000,000 triangle indices.
