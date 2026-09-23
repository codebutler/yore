# Dialog

`Dialog` asks the user something in a desktop dialog box: a message to
acknowledge, a yes-or-no question, or a line of text. It works everywhere the
Desktop Library is loaded: Scribe, droplets, and Wrench programs.

Each call pauses the script until the user answers, then returns the answer
as an ordinary value. There are no callbacks: the next line runs after the
dialog closes.

```wren
var name = Dialog.prompt("What's your name?")
if (Dialog.confirm("Say hello to %(name)?")) {
  Dialog.alert("Hello, %(name)!")
  System.print("greeted %(name)") //> greeted Ada
}
```

Dialogs open in the middle of the screen, above every window. Every argument
must be a [String](help://wren:core:String); anything else aborts with a
message like `Expected 'String' argument for 'message'`.

### Dialog.alert(message)

Shows `message` with an **OK** button and waits until the user closes it.
Returns `null`. The dialog's title is the system default.

```wren
Dialog.alert("Backup finished.")
System.print("done") //> done
```

### Dialog.alert(message, title)

Like `Dialog.alert(message)`, with `title` in the dialog's title bar.

```wren
Dialog.alert("3 files copied.", "Backup")
```

### Dialog.confirm(message)

Shows `message` with **OK** and **Cancel** buttons. Returns `true` if the user
chose OK, and `false` if they chose Cancel, pressed Escape, or closed the
dialog.

```wren
if (Dialog.confirm("Empty the Trash?")) {
  System.print("emptying") //> emptying
} else {
  System.print("kept it")
}
```

### Dialog.prompt(message)

Shows `message` above a text field and returns what the user typed, as a
[String](help://wren:core:String), with spaces trimmed from both ends. The
field starts empty. Returns `null` if the user cancels (Cancel, Escape, or the
close box), so check before you use the answer.

```wren
var name = Dialog.prompt("Name for the new folder?")
if (name == null || name == "") {
  System.print("no name given")
} else {
  System.print("making %(name)") //> making Ada
}
```

### Dialog.prompt(message, defaultValue)

Like `Dialog.prompt(message)`, with the text field filled in with
`defaultValue`, selected so typing replaces it. Pressing OK without editing
returns `defaultValue`.

```wren
var file = Dialog.prompt("Save as:", "untitled.txt")
System.print(file) //> untitled.txt
```
