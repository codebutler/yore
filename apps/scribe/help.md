# Scribe

An editor and REPL for Wren scripts in one window — write a script on the
editor, run it, and try expressions interactively in the Console.

## Using it

- Type your script in the editor pane. Syntax errors are marked
  after a short pause, without running your code. Fixing the source clears
  the marks and error gutter.
- **Run** errors take precedence until you edit again. Live checks use fresh
  module state plus the stdlib; they cannot see variables from earlier REPL
  commands or Runs. Imports and foreign bindings are resolved only on Run.
  Live checks do not preflight bytecode capacity limits.
- **Run** executes the editor source against the shared VM (`Ctrl-R`).
- The Console below the editor runs single Wren expressions: type one at the prompt
  and press `Enter`. It shares the same VM as the editor, so values and classes
  you defined are available there too. The prompt is a Wren editor with
  completion, hover and signature help: `Shift+Enter` starts another line, and
  `Up`/`Down` on its first/last line bring back earlier entries. `Ctrl+.`
  (or right-click ▸ **Quick Fix…**) fixes a misspelt name there too, and
  `Ctrl+T` goes to a symbol in the script.
- **Stop** ends a running script, including an infinite loop, and resets its VM.
  The next Run starts fresh; other Scribe windows keep their state.
- **Reset VM** clears every defined variable and class to start fresh.
- **Clear** empties the REPL output.
- **Dictionary** in the Panels menu opens a reference of available script API.

## Panels

Use **Panels** at the end of the status bar, or the title palette's **View**
submenu, to show Console, Outline, Dictionary, Call Stack, Locals,
References, Problems, and History. Console starts below the editor;
other panels open when requested. The debugger reveals Call Stack and
Locals when execution pauses.

Drag a panel header or tab to dock it on another edge or combine it with
another panel as tabs. Drag outside the window to float it. Right-click
its header for **Float**, **Auto Hide**, or **Close**. Your arrangement is
remembered; **Reset Layout** in the Panels or View menu restores the defaults.
**History** in the title palette opens the dockable History panel.

## Code navigation

- **Hover** a name for what it is, with **Open in Help** for a library class.
- **Go to Definition** (`F12`, or right-click a name) jumps to where it is
  declared.
- **Signature help**: typing `(` or `,` in a call shows how it is called —
  every way (by how many arguments), the one your arguments match, and the
  argument you are typing underlined; library calls show their types
  (`Dialog.prompt(message: string, opts: …?) → string?`). `)`, leaving the call or `Escape`
  hides it.
- **Highlights**: rest the caret on a name and its other uses in the script
  are tinted, its declaration outlined and its assignments tinted deeper.
- A value's class follows how it was made: a `for` loop's variable is the
  kind of thing it walks (`for (i in 0...3)` is a Num), a block's parameter
  what the call hands it, `list[0]` the list's element, and a method that
  ends `return Point.new(…)` gives a Point — so hover and completion keep
  going along the chain.
- **Find All References** (`Shift+F12`, or right-click) lists every place a
  class, method, field or variable is used in the **References** tab under
  the editor (next to the Console), the declaration flagged. Click a row to
  show it; `Enter` or a double-click puts the caret there. It follows what
  the name means: a variable declared inside a loop is not the one of the
  same name outside it. The list follows your edits and undos.
- **Rename Symbol** (`F2`, or right-click) opens a prompt under the name,
  checks the new name as you type (legal Wren, not already taken where it
  would collide) and previews every line it changes. `Enter` renames — one
  undo step — and `Escape` leaves it. Names from the Wren library can't be
  renamed.
- **Problems** are marked as you type: a squiggle, a gutter mark, and the
  message when you rest the pointer on it. Scribe marks the compiler's errors
  (at the word they point to), a member a class does not have
  (`Dialog.opnFile`, with **Did you mean** `openFile`), a name inside a class
  that nothing declares, a call with the wrong number of arguments, a
  property called like a method (`"abc".count()`), a `var` inside a block
  that nothing uses, and an `import` of a module that does not exist (the
  only ones are `"random"` and `"meta"`). It only reports what it is sure of:
  a value it can't tell the class of is never marked. The status bar counts
  them; click the count for the **Problems** tab (next to Console and
  References). `Alt+F8` goes to the next problem and `Alt+Shift+F8` to the
  previous.
- **Quick fixes**: a lightbulb in the gutter marks a problem Scribe can fix
  — click it, press `Ctrl+.` (`⌘.` on a Mac) or right-click ▸ **Quick Fix /
  Refactor…**. Scribe changes a misspelt name to the one it meant, takes
  the parentheses off a property or puts them on a method, adds a call's
  missing arguments, and removes a `var` nothing uses. Each fix is one undo
  step. The same menu has **Extract Method** (inside a class; outside every
  class the selected lines become a function right where they were) and
  **Add Import** on `Random` or `Meta`.
- **Format Document** (`Shift+Alt+F`) and **Format Selection** re-indent and
  tidy spacing without moving a line break. Turn on **Format on Save** in
  the **Code** submenu and `Ctrl+S` formats the script before saving it.
- **Go to Symbol in File** (`Ctrl+Shift+O`, or `Ctrl+T`) lists the script's
  classes, methods, fields and variables; type part of a name and press
  `Enter`.
- These are also in the title palette's **Code** submenu.

## Keyboard

- `Tab` indents in the editor and `Shift-Tab` dedents; with a completion
  popup open, `Tab` accepts the highlighted suggestion.
- Because `Tab` types into the editor, use **`Escape` then `Tab`** to move
  focus out of it to the next control.

## Files

- Make a new script from the desktop **New** menu, or by launching Scribe from
  the Start menu. Scripts are saved as `.wren` files in your Documents folder.
- When another program changes the file, Scribe shows it. If you have changes
  that are not saved yet, Scribe asks whose version to keep.

## Drawing

A script can open a window with a **Canvas** and draw on it. The canvas asks
for its picture in its Paint event; the event's `painter` draws the whole
frame, in the script's own thread, so thousands of shapes a frame are cheap.
Set `animate` and an Update event comes before each Paint: move things on in
Update, draw them in Paint.

```wren
import "gui/toolkit" for Window
import "gui/pictures" for Canvas
import "gui/drawing" for Paint, Path
import "std/color" for Color

var turn = 0
var ink = Paint.new().stroke(2).color(Color.accent).cap("round")
var canvas = Canvas.new().fill()
canvas.onUpdate {|e| turn = turn + e.elapsed * 60 }
canvas.onPaint {|e|
  var p = e.painter
  p.clear(Color.window)
  var spiral = Path.new().moveTo(p.width / 2, p.height / 2)
  for (i in 0...360) {
    var a = (i * 4 + turn) * Num.pi / 180
    spiral.lineTo(p.width / 2 + a.cos * i / 3, p.height / 2 + a.sin * i / 3)
  }
  p.drawPath(spiral, ink)
}
canvas.animate = true
Window.new().title("Spiral").setBodySize(260, 260).children([canvas]).show()
```

See [Drawing](help://ref:gui/drawing) for everything a painter can draw.

## Tips

- The status bar shows the VM state and your cursor's line and column.
- Scripts can drive other apps through their scriptable verbs — see the
  [Scripting Reference](help://scripting-ref) for what each app exposes.

## Learning Wren

The [Wren section](help://wren) of Help covers the language and everything a
script can reach:

- [Language Guide](help://wren:guide:syntax) — syntax, classes, functions,
  fibers, errors, one topic per page. Every example runs in Scribe.
- [Core Library](help://wren:core:Num) — `Num`, `String`, `List`, `Map`,
  `Fiber`, `System` and the rest of the built-in classes.
- [Desktop Library](help://ref:system/files) — files, dialogs, the
  clipboard, other apps and system events (`Files`, `Dialog`, `Apps`, `Bus`, …),
  loaded in every script.
