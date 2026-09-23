# Wren binding signatures

Generated from the binding descriptors by `bun scripts/build-wren-signatures.mjs`;
`bun run typecheck` fails when it is stale. Edit the descriptor, then regenerate —
never this file. Each line is the canonical Wren signature, the host method it
reaches (`(Wren)`: answered in the VM), and its types. See `.claude/rules/wren.md`
§ Bindings.

## VFS (service)

Reads and writes files on the desktop's filesystem. Writes are limited to /Home and a neighbor's shared folder.

- `static read(_)` → `vfs.read` — `read(path: path) → string`. The text of the file at path.
- `static write(_,_)` → `vfs.write` — `write(path: path, body: string) → {path: path, id: string?}`. Writes body to path as a text file; returns the file's path and id.
- `static readBlob(_)` → `vfs.readBlob` — `readBlob(path: path) → bytes`. The raw bytes of the file at path, as a String.
- `static writeBin(_,_)` → `vfs.writeBin` — `writeBin(path: path, bytes: bytes) → {path: path, id: string?}`. Writes raw bytes to path; returns the file's path and id.
- `static list(_)` → `vfs.list` — `list(path: path) → List<{path: path?, name: string?, type: string?, id: string?}>`. The items in the folder at path.
- `static stat(_)` → `vfs.stat` — `stat(path: path) → {path: path?, type: string?, id: string?}?`. The path, type and id of the item at path, or null if nothing is there.
- `static exists(_)` → `vfs.exists` — `exists(path: path) → bool`. Whether a file or folder is at path.
- `static mkdir(_)` → `vfs.mkdir` — `mkdir(path: path)`. Creates a folder at path.
- `static moveToTrash(_)` → `vfs.moveToTrash` — `moveToTrash(path: path)`. Moves the item at path to the Trash.

## Clipboard (service)

Reads and replaces the text on the system clipboard.

- `static read()` → `clipboard.read` — `read() → string`. The text on the clipboard.
- `static write(_)` → `clipboard.write` — `write(text: string)`. Replaces the clipboard's contents with text.

## Dialog (service)

Asks the user something in a dialog box and returns the answer. The script waits until they answer.

- `static alert(_)` → `dialog.alert` — `alert(message: string)`. Shows message with an OK button. options is the title: a String, or {"title": …}.
- `static alert(_,_)` → `dialog.alert` — `alert(message: string, options: (string | {title: string?})?)`. Shows message with an OK button. options is the title: a String, or {"title": …}.
- `static confirm(_)` → `dialog.confirm` — `confirm(message: string) → bool`. Asks message with OK and Cancel: true for OK, false otherwise.
- `static confirm(_,_)` → `dialog.confirm` — `confirm(message: string, options: (string | {title: string?})?) → bool`. Asks message with OK and Cancel: true for OK, false otherwise.
- `static prompt(_)` → `dialog.prompt` — `prompt(message: string) → string?`. Asks for a line of text; null on Cancel. options is the starting text, or {"title": …, "default": …}.
- `static prompt(_,_)` → `dialog.prompt` — `prompt(message: string, options: (string | {title: string?, default: string?})?) → string?`. Asks for a line of text; null on Cancel. options is the starting text, or {"title": …, "default": …}.
- `static show(_)` → `dialog.show` — `show(message: string) → string?`. Shows message with buttons of your own; returns the label of the one chosen, or null (Escape).
- `static show(_,_)` → `dialog.show` — `show(message: string, options: {title: string?, buttons: List<string>?, icon: ("info" | "warning" | "error" | "question")?}?) → string?`. Shows message with buttons of your own; returns the label of the one chosen, or null (Escape).
- `static openFile()` → `dialog.openFile` — `openFile() → path?`. The desktop's file picker; returns the chosen file's path, or null. options: {"title": …, "folder": …, "kinds": ["image", …]}.
- `static openFile(_)` → `dialog.openFile` — `openFile(options: {title: string?, folder: path?, kinds: List<"note" | "image" | "music" | "movie" | "file">?}?) → path?`. The desktop's file picker; returns the chosen file's path, or null. options: {"title": …, "folder": …, "kinds": ["image", …]}.
- `static saveFile()` → `dialog.saveFile` — `saveFile() → path?`. The desktop's Save As picker; returns the path to write to, or null.
- `static saveFile(_)` → `dialog.saveFile` — `saveFile(options: {title: string?, folder: path?, name: string?}?) → path?`. The desktop's Save As picker; returns the path to write to, or null.
- `static pickColor()` → `dialog.pickColor` — `pickColor() → color?`. A colour picker starting at color; returns "#rrggbb", or null.
- `static pickColor(_)` → `dialog.pickColor` — `pickColor(color: color?) → color?`. A colour picker starting at color; returns "#rrggbb", or null.
- `static pickFont()` → `dialog.pickFont` — `pickFont() → Font?`. A font picker starting at font; returns the Font chosen, or null.
- `static pickFont(_)` → `dialog.pickFont` — `pickFont(font: Font?) → Font?`. A font picker starting at font; returns the Font chosen, or null.

## Timer (service)

Runs a block later, or again and again: Timer.every(1000) { … }, Timer.after(500) { … }.

- `static every(_,_)` → `timer.every` — `every(ms: num, fn: Fn()) → TimerHandle`. Runs fn every ms milliseconds (more than 0). A tick that comes while the last is still waiting to run is dropped.
- `static after(_,_)` → `timer.after` — `after(ms: num, fn: Fn()) → TimerHandle`. Runs fn once, ms milliseconds from now (0 or more).

## TimerHandle (class)

A timer Timer.every or Timer.after made: pause it, change its pace, or cancel it.

- `interval` → `timerhandle.interval` — `interval: num`. Its milliseconds. Setting it starts the wait again from now.
- `interval=(_)` → `timerhandle.interval=` — `interval=(value: num)`. Its milliseconds. Setting it starts the wait again from now.
- `enabled` → `timerhandle.enabled` — `enabled: bool`. false pauses it; true starts it again from now.
- `enabled=(_)` → `timerhandle.enabled=` — `enabled=(value: bool)`. false pauses it; true starts it again from now.
- `cancel()` → `timerhandle.cancel` — `cancel()`. Stops it for good.

## Date (value)

One moment in local time: year, month (1–12), day, weekday (0 = Sunday), hour, minute, second, millisecond, and epoch (milliseconds since 1970 UTC).

- `static now()` → `date.now` — `now() → Date`. The local date and time now.
- `static fromEpoch(_)` → `date.fromEpoch` — `fromEpoch(ms: num) → Date`. The local date and time ms milliseconds after 1 January 1970 UTC (Time.now's number).
- `year` — `year: int`.
- `month` — `month: int`.
- `day` — `day: int`.
- `weekday` — `weekday: int`.
- `hour` — `hour: int`.
- `minute` — `minute: int`.
- `second` — `second: int`.
- `millisecond` — `millisecond: int`.
- `epoch` — `epoch: num`.

## Font (value)

A font as one immutable value: face, size in pixels, and three styles.

- `static new(_,_)` (Wren) — `new(name: string, size: num)`. A Font in face name at size pixels, no styles.
- `static new(_,_,_,_,_)` (Wren) — `new(name: string, size: num, bold: bool, italic: bool, underline: bool)`. A Font with every part given.
- `name` — `name: string`. The face: "" for the default, or one of the desktop's faces.
- `size` — `size: num`. The size in pixels.
- `bold` — `bold: bool`. true when the text is bold.
- `italic` — `italic: bool`. true when the text is italic.
- `underline` — `underline: bool`. true when the text is underlined.
- `toString` (Wren) — `toString: string (read-only)`. The face, the size and the styles that are on.
- `withName(_)` (Wren) — `withName(name: string) → Font`. A copy in face name.
- `withSize(_)` (Wren) — `withSize(size: num) → Font`. A copy at size pixels.
- `withBold(_)` (Wren) — `withBold(bold: bool) → Font`. A copy, bold or not.
- `withItalic(_)` (Wren) — `withItalic(italic: bool) → Font`. A copy, italic or not.
- `withUnderline(_)` (Wren) — `withUnderline(underline: bool) → Font`. A copy, underlined or not.
- `==(_)` (Wren) — `==(other: any) → bool`. Whether other is a Font with the same face, size and styles.
- `!=(_)` (Wren) — `!=(other: any) → bool`. Whether == is not.

## PrintDocument (value)

A document to print, built in code with no printing in between: var doc = PrintDocument.new(), doc.font = Font.new("serif", 18), doc.line("Invoice"), doc.pageBreak(), then Printer.print(doc). Each line keeps the Font set when it was added.

- `static new()` (Wren) — `new()`. An empty document: one page, the default 14-pixel Font.
- `font` (Wren) — `font: Font`. The Font the next lines are added in.
- `font=(_)` (Wren) — `font=(value: Font)`. The Font the next lines are added in.
- `pageCount` (Wren) — `pageCount: int (read-only)`. How many pages the document has so far.
- `toString` (Wren) — `toString: string (read-only)`. The document, as text: how many pages it has.
- `line()` (Wren) — `line()`. Adds one line (any value, as text; a "\n" inside starts another line). line() adds a blank line.
- `line(_)` (Wren) — `line(text: any? = "")`. Adds one line (any value, as text; a "\n" inside starts another line). line() adds a blank line.
- `pageBreak()` (Wren) — `pageBreak()`. Starts the next page.

## Printer (service)

Prints a PrintDocument on the page Print Setup chose, unless the options say otherwise.

- `static print(_)` → `printer.print` — `print(doc: PrintDocument)`. Prints doc; options may set orientation and margin. A document with nothing on it prints nothing.
- `static print(_,_)` → `printer.print` — `print(doc: PrintDocument, options: {orientation: ("portrait" | "landscape")?, margin: ("normal" | "narrow" | "none")?}?)`. Prints doc; options may set orientation and margin. A document with nothing on it prints nothing.
