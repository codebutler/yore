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

## Event (value)

What every event handler and on<Event> closure receives: button1_Click(e), digitClick(e) { display.text = display.text + e.sender.text }, text1.onKeyDown {|e| … }. Key events are a KeyEvent, mouse events a MouseEvent, drags a DragEvent — each is an Event. A handler that declares no parameter just ignores it.

- `sender` — `sender: Control | Form | Menu`. The control, form or menu item the event happened to.
- `type` — `type: string`. The event's name: "Click", "KeyDown", "MouseMove" …
- `defaultPrevented` (Wren) — `defaultPrevented: bool (read-only)`. Whether preventDefault() was called.
- `toString` (Wren) — `toString: string (read-only)`. The event and its sender, as text.
- `preventDefault()` (Wren) — `preventDefault()`. KeyDown: the key's default does not happen — the character is not typed, Enter does not press the Default button, a menu shortcut does not run. MouseDown: the click this press makes does not run. Other events have no default.

## KeyEvent (value is Event)

What KeyDown and KeyUp handlers receive — an Event with the key: if (e.ctrl && e.key == "s") { e.preventDefault() … }. The caret keys (arrows, Home, End, Tab) and the clipboard chords are the browser's and cannot be stopped.

- `key` — `key: string`. The key as the browser names it: "a", "A", "7", " " (Space), "Enter", "Escape", "Backspace", "ArrowUp", "F5".
- `repeat` — `repeat: bool`. Whether the key is held down and repeating.
- `ctrl` — `ctrl: bool`. Whether Ctrl was held.
- `shift` — `shift: bool`. Whether Shift was held.
- `alt` — `alt: bool`. Whether Alt (Option) was held.
- `meta` — `meta: bool`. Whether ⌘ (or the Windows key) was held.

## MouseEvent (value is Event)

What MouseDown, MouseUp and MouseMove handlers receive — an Event with the pointer: e.button, e.x, e.y.

- `button` — `button: ("left" | "right" | "middle")?`. MouseDown/MouseUp: "left", "right" or "middle" (null for MouseMove).
- `buttons` — `buttons: List<"left" | "right" | "middle">`. The buttons held, as a List ("left", "right", "middle").
- `x` — `x: num`. Pixels from the sender's left edge.
- `y` — `y: num`. Pixels from the sender's top edge.
- `ctrl` — `ctrl: bool`. Whether Ctrl was held.
- `shift` — `shift: bool`. Whether Shift was held.
- `alt` — `alt: bool`. Whether Alt (Option) was held.
- `meta` — `meta: bool`. Whether ⌘ (or the Windows key) was held.

## DragEvent (value is Event)

The one event object every drag and drop handler receives — an Event (sender, type) with the drag's own members. `Fruit_DragStart(e) { e.data = Fruit.selected }`, `Basket_DragOver(e) { e.accept() }`, `Basket_Drop(e) { Basket.items.add(e.data) }`; a shared handler or `Basket.onDrop {|e| … }` gets the same object.

- `x` — `x: num`. Where the pointer is, in pixels from the left of the sender.
- `y` — `y: num`. Where the pointer is, in pixels from the top of the sender.
- `state` — `state: ("enter" | "over" | "leave")?`. DragOver: "enter" as the drag arrives, "over" as it moves, "leave" as it goes.
- `paths` — `paths: List<path>?`. Files from Filer: the list of their full paths. Null for a control's drag.
- `data` (Wren) — `data: any`. What the drag carries: the dragged control, unless DragStart set something else (any value). For files from Filer, their paths.
- `data=(_)` (Wren) — `data=(value: any)`. What the drag carries: the dragged control, unless DragStart set something else (any value). For files from Filer, their paths.
- `dropped` (Wren) — `dropped: bool (read-only)`. DragEnd: whether a Drop handler took the drag.
- `target` (Wren) — `target: (Control | Form | Menu)? (read-only)`. DragEnd: the control or form it was dropped on (null when nothing took it).
- `accept()` (Wren) — `accept()`. DragOver: take the drop here (the outline lights up). A target with a DragOver handler takes nothing it does not accept; one with none takes whatever AllowDrop lets in.
- `preventDefault()` (Wren) — `preventDefault()`. DragStart: do not drag after all. DragOver: the same as accept(), as in a browser.

## Control (class)

The base of every control: its name, where it is, whether it shows, its tag and group, and the focus and stacking methods.

- `name` (Wren) — `name: string? (read-only)`. The identifier code uses for this control: a member of its form (button1, or Forms.Main.button1 from elsewhere). Starts with a lowercase letter; letters, digits and underscores only.
- `left` → `control.left` — `left: num`. Distance from the left edge of the form, in pixels.
- `left=(_)` → `control.left=` — `left=(value: num)`. Distance from the left edge of the form, in pixels.
- `top` → `control.top` — `top: num`. Distance from the top edge of the form, in pixels.
- `top=(_)` → `control.top=` — `top=(value: num)`. Distance from the top edge of the form, in pixels.
- `width` → `control.width` — `width: num`. Width of the control, in pixels.
- `width=(_)` → `control.width=` — `width=(value: num)`. Width of the control, in pixels.
- `height` → `control.height` — `height: num`. Height of the control, in pixels.
- `height=(_)` → `control.height=` — `height=(value: num)`. Height of the control, in pixels.
- `widthSizing` → `control.widthSizing` — `widthSizing: "fixed" | "hug" | "fill"`. How the control's width is decided: "fixed" (its Width), "hug" (its content's width — a Row, Column or GroupBox hugs the controls in it) or "fill" (its container's space: a share of a Row's free width, stretched across a Column, or stretched to the form or box keeping its margins).
- `widthSizing=(_)` → `control.widthSizing=` — `widthSizing=(value: "fixed" | "hug" | "fill")`. How the control's width is decided: "fixed" (its Width), "hug" (its content's width — a Row, Column or GroupBox hugs the controls in it) or "fill" (its container's space: a share of a Row's free width, stretched across a Column, or stretched to the form or box keeping its margins).
- `heightSizing` → `control.heightSizing` — `heightSizing: "fixed" | "hug" | "fill"`. How the control's height is decided: "fixed" (its Height), "hug" (its content's height) or "fill" (its container's space: a share of a Column's free height, stretched across a Row, or stretched to the form or box keeping its margins).
- `heightSizing=(_)` → `control.heightSizing=` — `heightSizing=(value: "fixed" | "hug" | "fill")`. How the control's height is decided: "fixed" (its Height), "hug" (its content's height) or "fill" (its container's space: a share of a Column's free height, stretched across a Row, or stretched to the form or box keeping its margins).
- `visible` → `control.visible` — `visible: bool`. Whether the control is shown at run time. The designer always shows it.
- `visible=(_)` → `control.visible=` — `visible=(value: bool)`. Whether the control is shown at run time. The designer always shows it.
- `tag` (Wren) — `tag: any`. Text to keep with the control. In code, tag holds any value (a Map, a List, a number) and starts as this text.
- `tag=(_)` (Wren) — `tag=(value: any)`. Text to keep with the control. In code, tag holds any value (a Map, a List, a number) and starts as this text.
- `group` → `control.group` — `group: text`. A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order — a keypad or a board as one list. Blank is no group.
- `group=(_)` → `control.group=` — `group=(value: text)`. A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order — a keypad or a board as one list. Blank is no group.
- `setFocus()` → `control.setFocus` — `setFocus()`. Gives the control the keyboard focus.
- `move(_,_)` → `control.move` — `move(left: num, top: num)`. Moves the control (and resizes it, given a width and height) in one step.
- `move(_,_,_)` → `control.move` — `move(left: num, top: num, width: num?)`. Moves the control (and resizes it, given a width and height) in one step.
- `move(_,_,_,_)` → `control.move` — `move(left: num, top: num, width: num?, height: num?)`. Moves the control (and resizes it, given a width and height) in one step.
- `bringToFront()` → `control.bringToFront` — `bringToFront()`. Puts the control in front of the other controls in its container.
- `sendToBack()` → `control.sendToBack` — `sendToBack()`. Puts the control behind the other controls in its container.
- `remove()` (Wren) — `remove()`. Takes the control off its form. It keeps its properties and handlers and can be added again.

## VisualControl (class is Control)

The base of every control with a face: enabled, the Tab order, a tooltip, colours, a Font, and drag and drop.

- `enabled` → `visualcontrol.enabled` — `enabled: bool`. Whether the control responds to the user.
- `enabled=(_)` → `visualcontrol.enabled=` — `enabled=(value: bool)`. Whether the control responds to the user.
- `backColor` → `visualcontrol.backColor` — `backColor: color?`. Background colour. Theme follows the desktop's light/dark palette.
- `backColor=(_)` → `visualcontrol.backColor=` — `backColor=(value: color?)`. Background colour. Theme follows the desktop's light/dark palette.
- `draggable` → `visualcontrol.draggable` — `draggable: bool`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `draggable=(_)` → `visualcontrol.draggable=` — `draggable=(value: bool)`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `allowDrop` → `visualcontrol.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `allowDrop=(_)` → `visualcontrol.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `tabIndex` → `visualcontrol.tabIndex` — `tabIndex: int`. The control's position in the form's Tab order.
- `tabIndex=(_)` → `visualcontrol.tabIndex=` — `tabIndex=(value: int)`. The control's position in the form's Tab order.
- `toolTip` → `visualcontrol.toolTip` — `toolTip: text`. Text shown when the pointer rests on the control at run time.
- `toolTip=(_)` → `visualcontrol.toolTip=` — `toolTip=(value: text)`. Text shown when the pointer rests on the control at run time.
- `foreColor` → `visualcontrol.foreColor` — `foreColor: color?`. Text colour. Theme follows the desktop's light/dark palette.
- `foreColor=(_)` → `visualcontrol.foreColor=` — `foreColor=(value: color?)`. Text colour. Theme follows the desktop's light/dark palette.
- `font` → `visualcontrol.font` — `font: Font`. The text's Font: face, size and styles, as one value. Change it with the Font's with… methods: title.font = title.font.withSize(24).withBold(true).
- `font=(_)` → `visualcontrol.font=` — `font=(value: Font)`. The text's Font: face, size and styles, as one value. Change it with the Font's with… methods: title.font = title.font.withSize(24).withBold(true).

## PictureBox (class is VisualControl)

A picture, a surface to draw on (line, circle, print…), and a container for other controls.

- `static new()` (Wren) — `new()`. Makes a PictureBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `picture` → `picturebox.picture` — `picture: path`. A picture shown behind the drawing: type a file path, or browse for one.
- `picture=(_)` → `picturebox.picture=` — `picture=(value: path)`. A picture shown behind the drawing: type a file path, or browse for one.
- `stretch` → `picturebox.stretch` — `stretch: bool`. Whether the picture is stretched to fill the box.
- `stretch=(_)` → `picturebox.stretch=` — `stretch=(value: bool)`. Whether the picture is stretched to fill the box.
- `borderStyle` → `picturebox.borderStyle` — `borderStyle: "none" | "fixed"`. Whether the box has a border.
- `borderStyle=(_)` → `picturebox.borderStyle=` — `borderStyle=(value: "none" | "fixed")`. Whether the box has a border.
- `drawWidth` → `picturebox.drawWidth` — `drawWidth: num`. How wide line, box and circle draw, in pixels.
- `drawWidth=(_)` → `picturebox.drawWidth=` — `drawWidth=(value: num)`. How wide line, box and circle draw, in pixels.
- `currentX` → `picturebox.currentX` — `currentX: num`. Where the next print writes, from the left, in pixels.
- `currentX=(_)` → `picturebox.currentX=` — `currentX=(value: num)`. Where the next print writes, from the left, in pixels.
- `currentY` → `picturebox.currentY` — `currentY: num`. Where the next print writes, from the top, in pixels.
- `currentY=(_)` → `picturebox.currentY=` — `currentY=(value: num)`. Where the next print writes, from the top, in pixels.
- `cls()` → `picturebox.cls` — `cls()`. Clears everything drawn; CurrentX/CurrentY go to 0, 0.
- `line(_,_,_,_)` → `picturebox.line` — `line(x1: num, y1: num, x2: num, y2: num)`. Draws a line in ForeColor (or the colour given, a Color value), DrawWidth wide.
- `line(_,_,_,_,_)` → `picturebox.line` — `line(x1: num, y1: num, x2: num, y2: num, color: color?)`. Draws a line in ForeColor (or the colour given, a Color value), DrawWidth wide.
- `box(_,_,_,_)` → `picturebox.box` — `box(x: num, y: num, width: num, height: num)`. Draws a rectangle's outline in ForeColor.
- `fillBox(_,_,_,_,_)` → `picturebox.fillBox` — `fillBox(x: num, y: num, width: num, height: num, color: color)`. Fills a rectangle with the colour given.
- `circle(_,_,_)` → `picturebox.circle` — `circle(x: num, y: num, radius: num)`. Draws a circle's outline around (x, y) in ForeColor (or the colour given).
- `circle(_,_,_,_)` → `picturebox.circle` — `circle(x: num, y: num, radius: num, color: color?)`. Draws a circle's outline around (x, y) in ForeColor (or the colour given).
- `fillCircle(_,_,_,_)` → `picturebox.fillCircle` — `fillCircle(x: num, y: num, radius: num, color: color)`. Fills a circle with the colour given.
- `pset(_,_)` → `picturebox.pset` — `pset(x: num, y: num)`. Sets one pixel to ForeColor (or the colour given).
- `pset(_,_,_)` → `picturebox.pset` — `pset(x: num, y: num, color: color?)`. Sets one pixel to ForeColor (or the colour given).
- `print(_)` → `picturebox.print` — `print(text: text)`. Writes text at CurrentX, CurrentY; the next print goes on the line below.
- `refresh()` → `picturebox.refresh` — `refresh()`. Runs Paint now (after clearing, when AutoRedraw is off).
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the box.
- `onPaint(_)` (Wren) — `onPaint(fn: Fn(e))`. Draw here: runs when the box is first shown, resized, or refreshed.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the box.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Label (class is VisualControl)

Text the user reads: a caption, a result, an access key for the next control.

- `static new()` (Wren) — `new()`. Makes a Label at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `label.text` — `text: text`. The text displayed in the label. Line breaks are kept. An & before a letter makes it an access key that moves the focus to the next control in Tab order.
- `text=(_)` → `label.text=` — `text=(value: text)`. The text displayed in the label. Line breaks are kept. An & before a letter makes it an access key that moves the focus to the next control in Tab order.
- `alignment` → `label.alignment` — `alignment: "left" | "right" | "center" | "justify"`. How the text's lines are aligned inside the label: left, right, centred, or justified to both edges.
- `alignment=(_)` → `label.alignment=` — `alignment=(value: "left" | "right" | "center" | "justify")`. How the text's lines are aligned inside the label: left, right, centred, or justified to both edges.
- `verticalAlignment` → `label.verticalAlignment` — `verticalAlignment: "top" | "middle" | "bottom"`. Where the text sits between the label's top and bottom.
- `verticalAlignment=(_)` → `label.verticalAlignment=` — `verticalAlignment=(value: "top" | "middle" | "bottom")`. Where the text sits between the label's top and bottom.
- `useMnemonic` → `label.useMnemonic` — `useMnemonic: bool`. Whether an & in the text marks an access key. Off shows every & as written.
- `useMnemonic=(_)` → `label.useMnemonic=` — `useMnemonic=(value: bool)`. Whether an & in the text marks an access key. Off shows every & as written.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the label.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the label.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## TextBox (class is VisualControl)

An editable text field (one line, or several).

- `static new()` (Wren) — `new()`. Makes a TextBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `textbox.text` — `text: text`. The text in the box.
- `text=(_)` → `textbox.text=` — `text=(value: text)`. The text in the box.
- `alignment` → `textbox.alignment` — `alignment: "left" | "right" | "center"`. How the text is aligned inside the box.
- `alignment=(_)` → `textbox.alignment=` — `alignment=(value: "left" | "right" | "center")`. How the text is aligned inside the box.
- `verticalAlignment` → `textbox.verticalAlignment` — `verticalAlignment: "top" | "middle" | "bottom"`. Where a single line of text sits between the box's top and bottom. A multi-line box starts at the top and scrolls.
- `verticalAlignment=(_)` → `textbox.verticalAlignment=` — `verticalAlignment=(value: "top" | "middle" | "bottom")`. Where a single line of text sits between the box's top and bottom. A multi-line box starts at the top and scrolls.
- `multiline` → `textbox.multiline` — `multiline: bool`. Whether the box holds several lines.
- `multiline=(_)` → `textbox.multiline=` — `multiline=(value: bool)`. Whether the box holds several lines.
- `password` → `textbox.password` — `password: bool`. Whether typed characters are hidden behind dots (a password field).
- `password=(_)` → `textbox.password=` — `password=(value: bool)`. Whether typed characters are hidden behind dots (a password field).
- `locked` → `textbox.locked` — `locked: bool`. Whether the text can be read but not edited.
- `locked=(_)` → `textbox.locked=` — `locked=(value: bool)`. Whether the text can be read but not edited.
- `maxLength` → `textbox.maxLength` — `maxLength: num`. The most characters allowed; 0 is no limit.
- `maxLength=(_)` → `textbox.maxLength=` — `maxLength=(value: num)`. The most characters allowed; 0 is no limit.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user changed the text (typing, pasting, cutting). Setting text from code raises nothing.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked in the box.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked in the box.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## GroupBox (class is VisualControl)

A captioned frame around related controls; its RadioButtons are one set.

- `static new()` (Wren) — `new()`. Makes a GroupBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `groupbox.text` — `text: text`. The title on the frame's top edge.
- `text=(_)` → `groupbox.text=` — `text=(value: text)`. The title on the frame's top edge.
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the frame.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the frame.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Button (class is VisualControl)

A push button: the user clicks it (or presses its access key) to act.

- `static new()` (Wren) — `new()`. Makes a Button at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `button.text` — `text: text`. The text displayed on the button. An & before a letter makes it the access key.
- `text=(_)` → `button.text=` — `text=(value: text)`. The text displayed on the button. An & before a letter makes it the access key.
- `default` → `button.default` — `default: bool`. Whether Enter clicks this button at run time (unless another button has the focus). One per form.
- `default=(_)` → `button.default=` — `default=(value: bool)`. Whether Enter clicks this button at run time (unless another button has the focus). One per form.
- `cancel` → `button.cancel` — `cancel: bool`. Whether Escape clicks this button at run time. One per form.
- `cancel=(_)` → `button.cancel=` — `cancel=(value: bool)`. Whether Escape clicks this button at run time. One per form.
- `verticalAlignment` → `button.verticalAlignment` — `verticalAlignment: "top" | "middle" | "bottom"`. Where the caption sits between the button's top and bottom.
- `verticalAlignment=(_)` → `button.verticalAlignment=` — `verticalAlignment=(value: "top" | "middle" | "bottom")`. Where the caption sits between the button's top and bottom.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The button was clicked (or its key was pressed).
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## CheckBox (class is VisualControl)

An on/off option with a caption.

- `static new()` (Wren) — `new()`. Makes a CheckBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `checkbox.text` — `text: text`. The text beside the box. An & before a letter makes it the access key.
- `text=(_)` → `checkbox.text=` — `text=(value: text)`. The text beside the box. An & before a letter makes it the access key.
- `value` → `checkbox.value` — `value: bool`. Whether the box is checked.
- `value=(_)` → `checkbox.value=` — `value=(value: bool)`. Whether the box is checked.
- `verticalAlignment` → `checkbox.verticalAlignment` — `verticalAlignment: "top" | "middle" | "bottom"`. Where the box and its caption sit between the control's top and bottom.
- `verticalAlignment=(_)` → `checkbox.verticalAlignment=` — `verticalAlignment=(value: "top" | "middle" | "bottom")`. Where the box and its caption sit between the control's top and bottom.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user checked or cleared the box.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## RadioButton (class is VisualControl)

One of a set of exclusive options: the RadioButtons in one container are one set.

- `static new()` (Wren) — `new()`. Makes a RadioButton at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `radiobutton.text` — `text: text`. The text beside the button. An & before a letter makes it the access key.
- `text=(_)` → `radiobutton.text=` — `text=(value: text)`. The text beside the button. An & before a letter makes it the access key.
- `value` → `radiobutton.value` — `value: bool`. Whether this option is the chosen one. Choosing it clears the others in its container.
- `value=(_)` → `radiobutton.value=` — `value=(value: bool)`. Whether this option is the chosen one. Choosing it clears the others in its container.
- `verticalAlignment` → `radiobutton.verticalAlignment` — `verticalAlignment: "top" | "middle" | "bottom"`. Where the button and its caption sit between the control's top and bottom.
- `verticalAlignment=(_)` → `radiobutton.verticalAlignment=` — `verticalAlignment=(value: "top" | "middle" | "bottom")`. Where the button and its caption sit between the control's top and bottom.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user chose this option.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## ComboBox (class is VisualControl)

A drop-down list of items the user picks one from.

- `static new()` (Wren) — `new()`. Makes a ComboBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `items` (Wren) — `items: any`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `items=(_)` (Wren) — `items=(value: any)`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `sorted` → `combobox.sorted` — `sorted: bool`. Whether the items are shown in alphabetical order.
- `sorted=(_)` → `combobox.sorted=` — `sorted=(value: bool)`. Whether the items are shown in alphabetical order.
- `selectedIndex` → `combobox.selectedIndex` — `selectedIndex: int?`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selectedIndex=(_)` → `combobox.selectedIndex=` — `selectedIndex=(value: int?)`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selected` → `combobox.selected` — `selected: text?`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `selected=(_)` → `combobox.selected=` — `selected=(value: text?)`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user picked an item.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user picked an item (e.sender.selected is it).
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## ListBox (class is VisualControl)

A scrolling list of items the user picks from.

- `static new()` (Wren) — `new()`. Makes a ListBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `items` (Wren) — `items: any`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `items=(_)` (Wren) — `items=(value: any)`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `sorted` → `listbox.sorted` — `sorted: bool`. Whether the items are shown in alphabetical order.
- `sorted=(_)` → `listbox.sorted=` — `sorted=(value: bool)`. Whether the items are shown in alphabetical order.
- `selectedIndex` → `listbox.selectedIndex` — `selectedIndex: int?`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selectedIndex=(_)` → `listbox.selectedIndex=` — `selectedIndex=(value: int?)`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selected` → `listbox.selected` — `selected: text?`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `selected=(_)` → `listbox.selected=` — `selected=(value: text?)`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user picked an item (e.sender.selected is it).
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked an item.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## HSlider (class is VisualControl)

A horizontal slider the user drags to a value between Min and Max.

- `static new()` (Wren) — `new()`. Makes a HSlider at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `value` → `hslider.value` — `value: num`. The current position, between Min and Max.
- `value=(_)` → `hslider.value=` — `value=(value: num)`. The current position, between Min and Max.
- `min` → `hslider.min` — `min: num`. The value at the start of the track.
- `min=(_)` → `hslider.min=` — `min=(value: num)`. The value at the start of the track.
- `max` → `hslider.max` — `max: num`. The value at the end of the track.
- `max=(_)` → `hslider.max=` — `max=(value: num)`. The value at the end of the track.
- `smallChange` → `hslider.smallChange` — `smallChange: num`. How far one arrow key moves it.
- `smallChange=(_)` → `hslider.smallChange=` — `smallChange=(value: num)`. How far one arrow key moves it.
- `largeChange` → `hslider.largeChange` — `largeChange: num`. How far one Page key moves it.
- `largeChange=(_)` → `hslider.largeChange=` — `largeChange=(value: num)`. How far one Page key moves it.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user settled on a value (a drag released, a key pressed).
- `onScroll(_)` (Wren) — `onScroll(fn: Fn(e))`. The thumb is being dragged.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## VSlider (class is VisualControl)

A vertical slider (Min at the bottom) the user drags to a value between Min and Max.

- `static new()` (Wren) — `new()`. Makes a VSlider at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `value` → `vslider.value` — `value: num`. The current position, between Min and Max.
- `value=(_)` → `vslider.value=` — `value=(value: num)`. The current position, between Min and Max.
- `min` → `vslider.min` — `min: num`. The value at the start of the track.
- `min=(_)` → `vslider.min=` — `min=(value: num)`. The value at the start of the track.
- `max` → `vslider.max` — `max: num`. The value at the end of the track.
- `max=(_)` → `vslider.max=` — `max=(value: num)`. The value at the end of the track.
- `smallChange` → `vslider.smallChange` — `smallChange: num`. How far one arrow key moves it.
- `smallChange=(_)` → `vslider.smallChange=` — `smallChange=(value: num)`. How far one arrow key moves it.
- `largeChange` → `vslider.largeChange` — `largeChange: num`. How far one Page key moves it.
- `largeChange=(_)` → `vslider.largeChange=` — `largeChange=(value: num)`. How far one Page key moves it.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user settled on a value (a drag released, a key pressed).
- `onScroll(_)` (Wren) — `onScroll(fn: Fn(e))`. The thumb is being dragged.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Image (class is VisualControl)

A picture from a file, fitted into the control or stretched to fill it.

- `static new()` (Wren) — `new()`. Makes a Image at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `picture` → `image.picture` — `picture: path`. The picture to show: type a file path, or browse for one with the button beside it.
- `picture=(_)` → `image.picture=` — `picture=(value: path)`. The picture to show: type a file path, or browse for one with the button beside it.
- `stretch` → `image.stretch` — `stretch: bool`. Whether the picture is stretched to fill the control, or fitted inside it.
- `stretch=(_)` → `image.stretch=` — `stretch=(value: bool)`. Whether the picture is stretched to fill the control, or fitted inside it.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the picture.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the picture.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## ProgressBar (class is VisualControl)

A bar that shows how far along something is, between Min and Max.

- `static new()` (Wren) — `new()`. Makes a ProgressBar at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `value` → `progressbar.value` — `value: num`. How far along the bar is, between Min and Max.
- `value=(_)` → `progressbar.value=` — `value=(value: num)`. How far along the bar is, between Min and Max.
- `min` → `progressbar.min` — `min: num`. The value of an empty bar.
- `min=(_)` → `progressbar.min=` — `min=(value: num)`. The value of an empty bar.
- `max` → `progressbar.max` — `max: num`. The value of a full bar.
- `max=(_)` → `progressbar.max=` — `max=(value: num)`. The value of a full bar.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the bar.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## DirList (class is VisualControl)

The folders from the root down to Path, for the user to open.

- `static new()` (Wren) — `new()`. Makes a DirList at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `path` → `dirlist.path` — `path: path`. The open folder. Double-clicking a folder opens it.
- `path=(_)` → `dirlist.path=` — `path=(value: path)`. The open folder. Double-clicking a folder opens it.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. Path changed (a folder was opened).
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user selected a folder.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## FileList (class is VisualControl)

The files in a folder, matching a pattern, for the user to pick from.

- `static new()` (Wren) — `new()`. Makes a FileList at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `path` → `filelist.path` — `path: path`. The folder whose files are listed, e.g. /Home/Documents.
- `path=(_)` → `filelist.path=` — `path=(value: path)`. The folder whose files are listed, e.g. /Home/Documents.
- `pattern` → `filelist.pattern` — `pattern: text`. Which files to list: wildcards separated by ; (*.txt;*.md). *.* lists all.
- `pattern=(_)` → `filelist.pattern=` — `pattern=(value: text)`. Which files to list: wildcards separated by ; (*.txt;*.md). *.* lists all.
- `items` → `filelist.items` — `items: List<string> (read-only)`. The names of the files listed, as a List.
- `selectedIndex` → `filelist.selectedIndex` — `selectedIndex: int?`. Which file is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selectedIndex=(_)` → `filelist.selectedIndex=` — `selectedIndex=(value: int?)`. Which file is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selected` → `filelist.selected` — `selected: text?`. The selected file's name, or null. Setting it selects that file (it must be listed); null clears.
- `selected=(_)` → `filelist.selected=` — `selected=(value: text?)`. The selected file's name, or null. Setting it selects that file (it must be listed); null clears.
- `reload()` → `filelist.reload` — `reload()`. Reads the folder again (files added or removed since show up).
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user selected a file.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked a file.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Shape (class is Control)

A drawn figure — rectangle, square, oval, circle, rounded — with a fill and an outline.

- `static new()` (Wren) — `new()`. Makes a Shape at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `shape` → `shape.shape` — `shape: "rectangle" | "square" | "oval" | "circle" | "roundedRectangle" | "roundedSquare"`. The figure drawn in the control's rectangle.
- `shape=(_)` → `shape.shape=` — `shape=(value: "rectangle" | "square" | "oval" | "circle" | "roundedRectangle" | "roundedSquare")`. The figure drawn in the control's rectangle.
- `fillStyle` → `shape.fillStyle` — `fillStyle: "transparent" | "solid"`. Whether the inside is filled with FillColor.
- `fillStyle=(_)` → `shape.fillStyle=` — `fillStyle=(value: "transparent" | "solid")`. Whether the inside is filled with FillColor.
- `fillColor` → `shape.fillColor` — `fillColor: color?`. The inside's colour when FillStyle is Solid.
- `fillColor=(_)` → `shape.fillColor=` — `fillColor=(value: color?)`. The inside's colour when FillStyle is Solid.
- `borderColor` → `shape.borderColor` — `borderColor: color?`. The outline's colour.
- `borderColor=(_)` → `shape.borderColor=` — `borderColor=(value: color?)`. The outline's colour.
- `borderStyle` → `shape.borderStyle` — `borderStyle: "transparent" | "solid"`. Whether the outline is drawn.
- `borderStyle=(_)` → `shape.borderStyle=` — `borderStyle=(value: "transparent" | "solid")`. Whether the outline is drawn.
- `borderWidth` → `shape.borderWidth` — `borderWidth: num`. The outline's width, in pixels.
- `borderWidth=(_)` → `shape.borderWidth=` — `borderWidth=(value: num)`. The outline's width, in pixels.

## Line (class is Control)

A drawn line across the control's rectangle: horizontal, vertical or diagonal.

- `static new()` (Wren) — `new()`. Makes a Line at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `direction` → `line.direction` — `direction: "horizontal" | "vertical" | "down" | "up"`. Which way the line crosses the control's rectangle.
- `direction=(_)` → `line.direction=` — `direction=(value: "horizontal" | "vertical" | "down" | "up")`. Which way the line crosses the control's rectangle.
- `borderColor` → `line.borderColor` — `borderColor: color?`. The line's colour.
- `borderColor=(_)` → `line.borderColor=` — `borderColor=(value: color?)`. The line's colour.
- `borderWidth` → `line.borderWidth` — `borderWidth: num`. The line's width, in pixels.
- `borderWidth=(_)` → `line.borderWidth=` — `borderWidth=(value: num)`. The line's width, in pixels.

## Row (class is Control)

A layout box whose controls flow from left to right, spaced and aligned.

- `static new()` (Wren) — `new()`. Makes a Row at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `enabled` → `row.enabled` — `enabled: bool`. Whether the control responds to the user.
- `enabled=(_)` → `row.enabled=` — `enabled=(value: bool)`. Whether the control responds to the user.
- `backColor` → `row.backColor` — `backColor: color?`. Background colour. Theme follows the desktop's light/dark palette.
- `backColor=(_)` → `row.backColor=` — `backColor=(value: color?)`. Background colour. Theme follows the desktop's light/dark palette.
- `draggable` → `row.draggable` — `draggable: bool`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `draggable=(_)` → `row.draggable=` — `draggable=(value: bool)`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `allowDrop` → `row.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `allowDrop=(_)` → `row.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `spacing` → `row.spacing` — `spacing: num`. The gap between the controls inside, in pixels.
- `spacing=(_)` → `row.spacing=` — `spacing=(value: num)`. The gap between the controls inside, in pixels.
- `padding` → `row.padding` — `padding: num`. The space inside the box's edges, in pixels.
- `padding=(_)` → `row.padding=` — `padding=(value: num)`. The space inside the box's edges, in pixels.
- `justify` → `row.justify` — `justify: "start" | "center" | "end" | "between"`. Where the controls sit from left to right: packed at the start, centred, at the end, or spread out.
- `justify=(_)` → `row.justify=` — `justify=(value: "start" | "center" | "end" | "between")`. Where the controls sit from left to right: packed at the start, centred, at the end, or spread out.
- `align` → `row.align` — `align: "start" | "center" | "end"`. Where the controls sit across the box. A control that should fill it across sets its WidthSizing (in a Column) or HeightSizing (in a Row) to Fill.
- `align=(_)` → `row.align=` — `align=(value: "start" | "center" | "end")`. Where the controls sit across the box. A control that should fill it across sets its WidthSizing (in a Column) or HeightSizing (in a Row) to Fill.
- `borderStyle` → `row.borderStyle` — `borderStyle: "none" | "fixed"`. Whether the box draws a border at run time.
- `borderStyle=(_)` → `row.borderStyle=` — `borderStyle=(value: "none" | "fixed")`. Whether the box draws a border at run time.
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the box (not a control in it).
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Column (class is Control)

A layout box whose controls flow from top to bottom, spaced and aligned.

- `static new()` (Wren) — `new()`. Makes a Column at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `enabled` → `column.enabled` — `enabled: bool`. Whether the control responds to the user.
- `enabled=(_)` → `column.enabled=` — `enabled=(value: bool)`. Whether the control responds to the user.
- `backColor` → `column.backColor` — `backColor: color?`. Background colour. Theme follows the desktop's light/dark palette.
- `backColor=(_)` → `column.backColor=` — `backColor=(value: color?)`. Background colour. Theme follows the desktop's light/dark palette.
- `draggable` → `column.draggable` — `draggable: bool`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `draggable=(_)` → `column.draggable=` — `draggable=(value: bool)`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `allowDrop` → `column.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `allowDrop=(_)` → `column.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `spacing` → `column.spacing` — `spacing: num`. The gap between the controls inside, in pixels.
- `spacing=(_)` → `column.spacing=` — `spacing=(value: num)`. The gap between the controls inside, in pixels.
- `padding` → `column.padding` — `padding: num`. The space inside the box's edges, in pixels.
- `padding=(_)` → `column.padding=` — `padding=(value: num)`. The space inside the box's edges, in pixels.
- `justify` → `column.justify` — `justify: "start" | "center" | "end" | "between"`. Where the controls sit from top to bottom: packed at the start, centred, at the end, or spread out.
- `justify=(_)` → `column.justify=` — `justify=(value: "start" | "center" | "end" | "between")`. Where the controls sit from top to bottom: packed at the start, centred, at the end, or spread out.
- `align` → `column.align` — `align: "start" | "center" | "end"`. Where the controls sit across the box. A control that should fill it across sets its WidthSizing (in a Column) or HeightSizing (in a Row) to Fill.
- `align=(_)` → `column.align=` — `align=(value: "start" | "center" | "end")`. Where the controls sit across the box. A control that should fill it across sets its WidthSizing (in a Column) or HeightSizing (in a Row) to Fill.
- `borderStyle` → `column.borderStyle` — `borderStyle: "none" | "fixed"`. Whether the box draws a border at run time.
- `borderStyle=(_)` → `column.borderStyle=` — `borderStyle=(value: "none" | "fixed")`. Whether the box draws a border at run time.
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the box (not a control in it).
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Form (class)

The base of your form's class (`class Form1 is Form`). Inside it, `this` is the form (or just its members: text, width); another form is Forms.<Name>. Its handlers are named Form_Load, Form_Click, …

- `name` → `form.name` — `name: string (read-only)`. The form's class name.
- `text` → `form.text` — `text: text`. The window's title.
- `text=(_)` → `form.text=` — `text=(value: text)`. The window's title.
- `width` → `form.width` — `width: num`. Client width, in pixels.
- `width=(_)` → `form.width=` — `width=(value: num)`. Client width, in pixels.
- `height` → `form.height` — `height: num`. Client height, in pixels.
- `height=(_)` → `form.height=` — `height=(value: num)`. Client height, in pixels.
- `backColor` → `form.backColor` — `backColor: color?`. Background colour.
- `backColor=(_)` → `form.backColor=` — `backColor=(value: color?)`. Background colour.
- `visible` (Wren) — `visible: bool`. Whether the form's window is showing. Setting it shows or hides the form.
- `visible=(_)` (Wren) — `visible=(value: bool)`. Whether the form's window is showing. Setting it shows or hides the form.
- `allowDrop` → `form.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the form: dragged controls and files from Filer (Form_Drop).
- `allowDrop=(_)` → `form.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the form: dragged controls and files from Filer (Form_Drop).
- `controls` → `form.controls` — `controls: List<Control> (read-only)`. Every control on the form, in Tab order (run-time ones included), as a List.
- `show()` (Wren) — `show()`. Shows the form, loading it first (Form_Load runs). The code after it runs at once.
- `showDialog()` (Wren) — `showDialog() → any`. Loads the form fresh and shows it as a dialog: the code after it waits, and the program's other windows with it, until the dialog closes. Returns what the dialog passed to close(result) — null when the user closed its window. showDialog(arg) hands arg to the dialog's Form_Load(arg): var contact = Forms.Card.showDialog(blank).
- `showDialog(_)` (Wren) — `showDialog(arg: any?) → any`. Loads the form fresh and shows it as a dialog: the code after it waits, and the program's other windows with it, until the dialog closes. Returns what the dialog passed to close(result) — null when the user closed its window. showDialog(arg) hands arg to the dialog's Form_Load(arg): var contact = Forms.Card.showDialog(blank).
- `hide()` (Wren) — `hide()`. Hides the form. It stays loaded: its controls keep their values. (A dialog ends with close(result) instead.)
- `load()` (Wren) — `load()`. Loads the form without showing it (Form_Load runs once).
- `close()` (Wren) — `close()`. Unloads the form: Form_Unload runs, then its window closes. When no form is left loaded the program ends. A dialog's showDialog returns result: close({"name": NameText.text}) (null when none is given).
- `close(_)` (Wren) — `close(result: any?)`. Unloads the form: Form_Unload runs, then its window closes. When no form is left loaded the program ends. A dialog's showDialog returns result: close({"name": NameText.text}) (null when none is given).
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time (Button.new()) on the form, at its Left/Top. A GroupBox, PictureBox, Row or Column has add(control) too.
- `group(_)` → `form.group` — `group(name: text) → List<Control>`. Every control on the form whose Group is name, in Tab order, as a List: for (key in this.group("digits")) …
- `printForm()` → `form.printForm` — `printForm()`. Prints the form's client area as it looks now — typed text, moved controls and all — using Print Setup's page.
- `popup(_)` → `form.popup` — `popup(menu: Menu | List<Menu>)`. Pops up a menu — a Menu (its items) or a List of Menus — at the mouse, or at x, y in the form's client area (pixels). A click runs the item's Click as the next event; popup itself returns at once.
- `popup(_,_)` → `form.popup` — `popup(menu: Menu | List<Menu>, x: num?)`. Pops up a menu — a Menu (its items) or a List of Menus — at the mouse, or at x, y in the form's client area (pixels). A click runs the item's Click as the next event; popup itself returns at once.
- `popup(_,_,_)` → `form.popup` — `popup(menu: Menu | List<Menu>, x: num?, y: num?)`. Pops up a menu — a Menu (its items) or a List of Menus — at the mouse, or at x, y in the form's client area (pixels). A click runs the item's Click as the next event; popup itself returns at once.
- `onUnload(_)` (Wren) — `onUnload(fn: Fn(e))`. The form is closing (close(), or the user closed its window).
- `onResize(_)` (Wren) — `onResize(fn: Fn(e))`. The form's client area changed size: when it first shows, when the user resizes its window, or when code sets Width/Height. Anchored controls have already moved.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the form (not a control).
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the form.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down anywhere in the form's window (after the focused control heard it): e.key, e.ctrl … A shortcut: if (e.ctrl && e.key == "s") { e.preventDefault() … }.
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up anywhere in the form's window.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the form: e.button, e.x, e.y.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the form.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the form: e.x, e.y, e.buttons.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the form (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the form (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.

## Menu (class)

A menu item: one from the Menu Editor (a variable by its name, like a control), or one made in code with Menu.new(text) — Menu.new(text) {|e| … } handles its Click. Add made items to a submenu, or pass them to popup.

- `static new(_)` (Wren) — `new(text: text)`. A new item made in code (Menu.new("Open") {|e| … } handles its Click).
- `static new(_,_)` (Wren) — `new(text: text, fn: Fn(e)?)`. A new item made in code (Menu.new("Open") {|e| … } handles its Click).
- `name` (Wren) — `name: string? (read-only)`. The item's name (null if made in code).
- `text` → `menu.text` — `text: text`. What the menu shows.
- `text=(_)` → `menu.text=` — `text=(value: text)`. What the menu shows.
- `checked` → `menu.checked` — `checked: bool`. Whether the item shows a check mark.
- `checked=(_)` → `menu.checked=` — `checked=(value: bool)`. Whether the item shows a check mark.
- `enabled` → `menu.enabled` — `enabled: bool`. Whether the item can be clicked (a disabled item is greyed, its shortcut ignored).
- `enabled=(_)` → `menu.enabled=` — `enabled=(value: bool)`. Whether the item can be clicked (a disabled item is greyed, its shortcut ignored).
- `visible` → `menu.visible` — `visible: bool`. Whether the item is in the menu. popup still shows a hidden item's own items.
- `visible=(_)` → `menu.visible=` — `visible=(value: bool)`. Whether the item is in the menu. popup still shows a hidden item's own items.
- `shortcut` → `menu.shortcut` — `shortcut: string?`. The key that clicks it while the form is focused: "Ctrl+S", "F5"; null for none.
- `shortcut=(_)` → `menu.shortcut=` — `shortcut=(value: string?)`. The key that clicks it while the form is focused: "Ctrl+S", "F5"; null for none.
- `tag` (Wren) — `tag: any`. Any value your code keeps with the item; it starts as the Menu Editor's text.
- `tag=(_)` (Wren) — `tag=(value: any)`. Any value your code keeps with the item; it starts as the Menu Editor's text.
- `items` → `menu.items` — `items: List<Menu> (read-only)`. The item's own items (its submenu), as a List of Menus.
- `add(_)` → `menu.add` — `add(item: Menu) → Menu`. Adds a Menu to this item's submenu — at the end, or at index — and returns it.
- `add(_,_)` → `menu.add` — `add(item: Menu, index: int?) → Menu`. Adds a Menu to this item's submenu — at the end, or at index — and returns it.
- `remove(_)` → `menu.remove` — `remove(item: Menu)`. Takes a Menu out of this item's submenu.
- `clear()` → `menu.clear` — `clear()`. Empties this item's submenu.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user picked the item (or pressed its shortcut). e.sender is the item, so one handler can serve several. Item.onClick {|e| … } runs after the item's named handler, if it has one; null takes it off.

## Program (service)

The running program. (App is the scripting system's class for other apps, so Wrench's is Program.)

- `static title` → `program.title` — `title: string (read-only)`. The project's name (its file name without .wrench).
- `static path` → `program.path` — `path: string (read-only)`. The folder the project is saved in.
- `static end()` → `program.end` — `end()`. Ends the program at once, without Form_Unload (VB6's End).
- `static beep()` → `program.beep` — `beep()`. Plays the system beep.

## Screen (service)

The desktop the program runs on.

- `static width` → `screen.width` — `width: num (read-only)`. The desktop's width, in pixels.
- `static height` → `screen.height` — `height: num (read-only)`. The desktop's height, in pixels.

## Color (service)

Colours for ForeColor, BackColor and friends, as "#rrggbb" strings. Color.theme (null) follows the desktop's light/dark palette.

- `static black` (Wren) — `black = "#000000"`. #000000
- `static white` (Wren) — `white = "#ffffff"`. #ffffff
- `static gray` (Wren) — `gray = "#808080"`. #808080
- `static silver` (Wren) — `silver = "#c0c0c0"`. #c0c0c0
- `static red` (Wren) — `red = "#ff0000"`. #ff0000
- `static maroon` (Wren) — `maroon = "#800000"`. #800000
- `static yellow` (Wren) — `yellow = "#ffff00"`. #ffff00
- `static olive` (Wren) — `olive = "#808000"`. #808000
- `static green` (Wren) — `green = "#00ff00"`. #00ff00
- `static teal` (Wren) — `teal = "#008080"`. #008080
- `static cyan` (Wren) — `cyan = "#00ffff"`. #00ffff
- `static blue` (Wren) — `blue = "#0000ff"`. #0000ff
- `static navy` (Wren) — `navy = "#000080"`. #000080
- `static magenta` (Wren) — `magenta = "#ff00ff"`. #ff00ff
- `static purple` (Wren) — `purple = "#800080"`. #800080
- `static orange` (Wren) — `orange = "#ffa500"`. #ffa500
- `static theme` (Wren) — `theme = null`. Follow the desktop's theme colour.
- `static rgb(_,_,_)` (Wren) — `rgb(red: num, green: num, blue: num) → color`. A colour from three numbers 0–255, as "#rrggbb".

## Align (service)

Values for Alignment.

- `static left` (Wren) — `left = "left"`. Left-justified.
- `static right` (Wren) — `right = "right"`. Right-justified.
- `static center` (Wren) — `center = "center"`. Centred.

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
