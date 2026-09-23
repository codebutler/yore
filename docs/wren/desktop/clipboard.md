# Clipboard

`Clipboard` reads and replaces the text on the system clipboard, the same one
**Copy** and **Paste** use in every app. It works everywhere the Desktop
Library is loaded: Scribe, droplets, and Wrench programs.

```wren
var text = Clipboard.read()
Clipboard.write("\"" + text.trim() + "\"")
System.print(Clipboard.read()) //> "copied text"
```

Both calls wait for the browser, so the script pauses until the clipboard
answers. The browser may ask the user for permission the first time a page
reads the clipboard; if the user refuses, the call aborts. Only text is
supported: pictures and files on the clipboard read as nothing.

### Clipboard.read()

Returns the text on the clipboard as a [String](help://wren:core:String). An
empty clipboard returns `""`. If the browser won't give the clipboard up
(permission refused, or the page isn't focused), the fiber aborts with
`Clipboard read failed`.

```wren
var fiber = Fiber.new { Clipboard.read() }
var text = fiber.try()
if (fiber.error != null) {
  System.print("Couldn't read the clipboard.")
} else {
  System.print(text) //> copied text
}
```

### Clipboard.write(text)

Replaces the clipboard's contents with `text` and returns `null`. `text` must
be a [String](help://wren:core:String); anything else aborts with
`Expected 'String' argument for 'text'`. To copy a number, convert it first
with `toString`. If the browser refuses the write, the fiber aborts with
`Clipboard write failed`.

```wren
Clipboard.write((6 * 7).toString)
System.print(Clipboard.read()) //> 42
```
