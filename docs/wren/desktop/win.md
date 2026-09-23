# Win

A `Win` is one window of an app. [App.windows](help://wren:desktop:App)
returns them; each one lets a script read where the window is, move it,
retitle it, and close, focus, minimize or restore it. It works everywhere the
Desktop Library is loaded: Scribe, droplets, and Wrench programs.

```wren
var w = App.windows("calc")[0]
System.print(w.title) //> Calc
w.bounds = [40, 40, 260, 320]
w.focus()
```

A `Win` holds a snapshot taken when you got it. Reading a property like
`minimized` or `bounds` returns that snapshot and does not ask the desktop
again, so it can be out of date. Call `refresh()` for current values. Setting
a property or calling a method always acts on the live window.

`close()`, `focus()`, `minimize()`, `restore()`, `title=` and `bounds=`
count as controlling the app, so the first one may ask the user for
permission (see [App](help://wren:desktop:App)). If the window has closed
since you got the `Win`, they and `refresh()` abort with `UNKNOWN_WINDOW`.

### Win.new(ref)

Makes a `Win` from a [Map](help://wren:core:Map) that names a window by its
`app` and `id`. You rarely need this: `App.windows` builds `Win` objects for
you. It is useful when you saved a window's `app` and `id` earlier, for
example in a file. The other properties stay `null` until you call
`refresh()`.

```wren
var w = Win.new({"app": "calc", "id": "w_1"}).refresh()
System.print(w.title) //> Calc
```

### [key]

Reads a field from the snapshot by name, the same as the property with that
name: `w["bounds"]` is `w.bounds`. The keys are `app`, `id`, `label`,
`group`, `minimized`, `focused` and `bounds`. This form is kept for older
scripts that treated windows as maps.

```wren
var w = App.windows("calc")[0]
System.print(w["app"]) //> calc
```

### app

The id of the app that owns the window, such as `calc`.

```wren
System.print(App.windows("calc")[0].app) //> calc
```

### id

The window's id, a [String](help://wren:core:String). It stays the same for
as long as the window is open, so you can use it to find the window again,
for example with the `"window"` option of
[App.tell](help://wren:desktop:App).

```wren
var w = App.windows("calc")[0]
System.print(w.id) //> w_1
```

### label

The window's title, as it appeared in the snapshot. Same as `title`.

```wren
System.print(App.windows("calc")[0].label) //> Calc
```

### title

The window's title, as it appeared in the snapshot. Same as `label`. Set it
with `title=`.

```wren
System.print(App.windows("calc")[0].title) //> Calc
```

### group

The name of the group the window belongs to, or `null`. Windows that belong
together, like the parts of Amp, share a group. It can't be changed.

```wren
System.print(App.windows("calc")[0].group) //> null
```

### minimized

`true` if the window was minimized to the taskbar when the snapshot was
taken.

```wren
var w = App.windows("calc")[0]
if (w.minimized) w.restore()
```

### focused

`true` if the window was the active window when the snapshot was taken.

```wren
System.print(App.windows("calc")[0].focused) //> true
```

### bounds

The window's position and size as a [List](help://wren:core:List) of four
numbers, `[x, y, width, height]`, in pixels from the top-left of the
desktop.

```wren
var b = App.windows("calc")[0].bounds
System.print("%(b[2]) wide, %(b[3]) tall") //> 260 wide, 320 tall
```

### refresh()

Asks the desktop for the window's current state, updates every property, and
returns the `Win` itself, so you can chain it: `w.refresh().minimized`.
Aborts with `UNKNOWN_WINDOW` if the window has closed.

```wren
var w = App.windows("calc")[0]
Time.sleep(1000)
System.print(w.refresh().focused) //> true
```

### title=(value)

Changes the window's title to the [String](help://wren:core:String) `value`.
The snapshot updates too, so `title` reads the new value straight away.
Anything but a String aborts with `BAD_ARGS`.

```wren
var w = App.windows("calc")[0]
w.title = "Tip calculator"
System.print(w.title) //> Tip calculator
```

### bounds=(value)

Moves and resizes the window. `value` is a [List](help://wren:core:List)
`[x, y, width, height]` of numbers; the width and height must be above zero.
The window is kept on screen: a position that would put its title bar out of
reach is pulled back. Read `bounds` afterwards for where it ended up.

```wren
var w = App.windows("calc")[0]
w.bounds = [0, 0, 300, 360]
```

### group=(value)

A window's group can't be changed. Assigning it always aborts with
`WINDOW_PROP_READ_ONLY`; regrouping a live window would separate it from the
windows it belongs with.

```wren
var w = App.windows("calc")[0]
System.print(w.group == null) //> true
```

### close()

Closes the window, the same as its close box, and returns `null`. If the app
asks about unsaved changes, the call waits for that answer.

```wren
for (w in App.windows("calc")) w.close()
```

### focus()

Brings the window to the front and makes it active. Returns `null`.

```wren
App.windows("calc")[0].focus()
```

### minimize()

Minimizes the window to the taskbar. Returns `null`.

```wren
App.windows("calc")[0].minimize()
```

### restore()

Brings a minimized window back and raises it. Returns `null`.

```wren
var w = App.windows("calc")[0]
w.minimize()
w.restore()
```

### toString

A short description for printing, `<Win app#id>`.

```wren
System.print(App.windows("calc")[0]) //> <Win calc#w_1>
```
