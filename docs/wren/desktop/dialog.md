# Dialog

`Dialog` asks the user something in a desktop dialog box: a message to
acknowledge, a yes-or-no question, a line of text, a choice of buttons, a
file, a colour or a font. It works everywhere the Desktop Library is loaded:
Scribe, droplets, and Wrench programs.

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

From Scribe or a droplet, dialogs open in the middle of the screen, above
every window. In a Wrench program they are sheets on the form whose code
asked, titled with that form's text, and the rest of the program waits.

Most calls take an optional `options` [Map](help://wren:core:Map) as their
last argument. A key that is left out takes its default. Anything of the
wrong type aborts with a message that names the argument, like
`Expected 'String' argument for 'message'`.

### Dialog.alert(message)

Shows `message` with an **OK** button and waits until the user closes it.
Returns `null`.

```wren
Dialog.alert("Backup finished.")
System.print("done") //> done
```

### Dialog.alert(message, options)

Like `Dialog.alert(message)`, with a title. `options` is the title as a
[String](help://wren:core:String), or a Map `{"title": …}`.

```wren
Dialog.alert("3 files copied.", "Backup")
Dialog.alert("3 files copied.", {"title": "Backup"})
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

### Dialog.confirm(message, options)

Like `Dialog.confirm(message)`, with a title: a String, or `{"title": …}`.

```wren
System.print(Dialog.confirm("Replace the file?", "Save")) //> true
```

### Dialog.prompt(message)

Shows `message` above a text field and returns what the user typed, as a
String. The field starts empty. Returns `null` if the user cancels (Cancel,
Escape, or the close box), so check before you use the answer.

```wren
var name = Dialog.prompt("Name for the new folder?")
if (name == null || name == "") {
  System.print("no name given")
} else {
  System.print("making %(name)") //> making Ada
}
```

### Dialog.prompt(message, options)

Like `Dialog.prompt(message)`, with the field filled in, selected so typing
replaces it. `options` is that starting text as a String, or a Map
`{"default": …, "title": …}`.

```wren
var file = Dialog.prompt("Save as:", "untitled.txt")
System.print(file) //> untitled.txt
var city = Dialog.prompt("Where?", {"title": "Weather", "default": "Oslo"})
System.print(city) //> Oslo
```

### Dialog.show(message)

Shows `message` with an **OK** button and returns `"OK"`, or `null` when the
user presses Escape. `Dialog.show(message, options)` is where it earns its
place.

```wren
System.print(Dialog.show("Nothing to undo.")) //> OK
```

### Dialog.show(message, options)

Shows `message` with buttons of your own and returns the **label** of the one
the user chose, or `null` for Escape or the close box. The first button is the
default (Enter picks it). `options` is a Map:

| Key | Value |
|---|---|
| `"buttons"` | a [List](help://wren:core:List) of labels, `["OK"]` when left out |
| `"title"` | the title |
| `"icon"` | `"info"`, `"warning"`, `"error"` or `"question"` |

Compare the answer with the label you wrote, so the code reads like the
dialog does.

```wren
var answer = Dialog.show("Save changes to Notes?", {
  "buttons": ["Save", "Don't Save", "Cancel"],
  "icon": "question"
})
if (answer == "Save") System.print("saving") //> saving
if (answer == null || answer == "Cancel") System.print("stayed")
```

### Dialog.openFile()

The desktop's file picker, starting in `/Home/Documents`. Returns the path of
the file the user chose, or `null` if they cancelled.

```wren
var path = Dialog.openFile()
if (path != null) System.print(VFS.read(path)) //> Hello from the VFS
```

### Dialog.openFile(options)

Like `Dialog.openFile()`. `options` is a Map: `"title"`, `"folder"` (where
the picker starts), and `"kinds"`, a List of the kinds of file the user may
pick: `"note"`, `"image"`, `"music"`, `"movie"` and `"file"`.

```wren
var picture = Dialog.openFile({"folder": "/Home/Pictures", "kinds": ["image"]})
System.print(picture != null) //> true
```

### Dialog.saveFile()

The desktop's **Save As** picker. Returns the path to write to, or `null` if
the user cancelled. It does not write anything; pass the path to
[VFS](help://wren:desktop:VFS).

```wren
var path = Dialog.saveFile()
if (path != null) VFS.write(path, "notes")
```

### Dialog.saveFile(options)

Like `Dialog.saveFile()`. `options` is a Map: `"title"`, `"folder"`, and
`"name"`, the file name the picker suggests.

```wren
var path = Dialog.saveFile({"folder": "/Home/Documents", "name": "Bill.json"})
System.print(path) //> /Home/Documents/Bill.json
```

### Dialog.pickColor()

A colour picker starting at black. Returns the colour chosen as a
`"#rrggbb"` String, or `null` if the user cancelled.

```wren
var color = Dialog.pickColor()
System.print(color) //> #4a90d9
```

### Dialog.pickColor(color)

Like `Dialog.pickColor()`, starting at `color` (`"#rrggbb"`).

```wren
var color = Dialog.pickColor("#ffcc00")
```

### Dialog.pickFont()

A font picker: face, size, bold, italic and underline. Returns the
[Font](help://wren:desktop:Font) chosen, or `null` if the user cancelled.

```wren
var font = Dialog.pickFont()
System.print(font) //> serif 18px bold
```

### Dialog.pickFont(font)

Like `Dialog.pickFont()`, starting at `font`, a
[Font](help://wren:desktop:Font). In Wrench, pass a control's own font and
assign the answer back.

```wren
var font = Dialog.pickFont(Font.new("code", 12))
if (font != null) System.print(font.size) //> 18
```
