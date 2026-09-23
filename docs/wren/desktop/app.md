# App

`App` lets a script launch, arrange, and control other apps. It works
everywhere the Desktop Library is loaded: Scribe, droplets, and Wrench
programs.

Apps are named by their id, a short lowercase name such as `calc`, `text` or
`mail`. `App.list()` shows every id on the desktop.

```wren
if (!App.isRunning("text")) App.launch("text")
System.print(App.windowCount("calc")) //> 1
```

There are two kinds of call:

- **The Standard Suite** — `launch`, `activate`, `quit`, `kill`, `show`,
  `hide`, `isVisible`, `isRunning`, `windows` and `windowCount`. Every app
  answers these.
- **Verbs** — the things one app can do, called with `App.tell`. Calc can
  `press` a key, Mail can `compose` a message, and so on. The
  [Scripting Reference](help://scripting-ref) lists every app's verbs and
  their arguments.

Each call waits for the app, so the script pauses until the app has launched,
the verb has run, or the window has closed. The next line sees the result.

**Per-app classes.** Every app that declares verbs also gets a class of its
own, named after the app, so you can call verbs directly. The two lines in
this fiber do the same thing, pressing 7 on Calc. The user can refuse a
script permission to control an app, so the example catches that instead of
letting the script stop:

```wren
var fiber = Fiber.new {
  App.tell("calc", "press", {"key": "7"})
  Calc.press({"key": "7"})
}
fiber.try()
if (fiber.error != null) System.print("Couldn't use Calc: %(fiber.error)")
```

A verb's class method takes the same arguments as `App.tell`: none,
`(args)`, or `(args, opts)`. The class also has the Standard Suite with no
id: `Calc.launch()`, `Calc.isRunning()`, `Calc.windows()` and so on. The
class name is usually the app's name without spaces (`Calc`, `Mail`,
`Text`), though a few differ (the desktop's file manager is `Filer`); the
[Scripting Reference](help://scripting-ref) shows each one. Don't declare a
class of your own with one of these names.

**Permission.** The first time a script tries to control an app — launch it,
quit it, call a verb, move or close one of its windows — the user is asked
"Allow scripts to control Calc?" with **Always**, **Once** and **Never**.
Always and Never are remembered (change them later in Security settings).
Once lasts until the script's VM goes away: a Scribe run until **Reset VM**,
or a droplet until it quits. Questions that only look — `list`, `exists`,
`isRunning`, `isVisible`, `windows`, `windowCount` — never ask. If the user
says no, the call aborts with `PERMISSION_DENIED`.

**Errors.** A failed call aborts the fiber with a message that starts with a
code: `UNKNOWN_APP` (no such id), `UNKNOWN_VERB` (the app has no such verb),
`BAD_ARGS` (the arguments don't match the verb), `KIND_MISMATCH` (`show` or
`hide` on a wallpaper, screensaver or desktop game), `TIMEOUT`,
`PERMISSION_DENIED`, or `UNKNOWN_WINDOW`. Catch it with a fiber (see
[Errors](help://wren:guide:errors)):

```wren
var err = Fiber.new { App.launch("nope") }.try()
System.print(err) //> UNKNOWN_APP: no app "nope"
```

An id or verb that is not a [String](help://wren:core:String) aborts with
`Expected 'String' argument for 'id'` (or `'verb'`).

### App.list()

Returns a [List](help://wren:core:List) of every app on the desktop, running
or not. Each entry is a [Map](help://wren:core:Map) with:

- `id` — the id to pass to the other `App` calls.
- `label` — the name shown in the Start menu.
- `kind` — `app` for windowed apps; `wallpaper`, `saver` or `game` for the
  others.
- `category` — where it sits in the Start menu.
- `icon` — its icon name, or `null`.
- `isRunning` — `true` if it is open now.

```wren
for (app in App.list()) {
  if (app["isRunning"]) System.print(app["label"]) //> Calc
}
```

### App.exists(id)

Returns `true` if an app with this id is installed, `false` if not. Use it
before calling an app a user typed in.

```wren
System.print(App.exists("calc")) //> true
System.print(App.exists("nope")) //> false
```

### App.isRunning(id)

Returns `true` if the app is open now. An unknown id returns `false` rather
than aborting.

```wren
System.print(App.isRunning("calc")) //> true
System.print(App.isRunning("text")) //> false
```

### App.launch(id)

Opens the app and returns `null` once it is ready: for a windowed app, its
window is showing; for a wallpaper or screensaver, it has started. If the app
is already open, its window is shown again. Asks for permission the first
time.

```wren
App.launch("text")
```

### App.activate(id)

Launches the app if it isn't open, then brings its window to the front.
Returns `null`. Use this when the app should end up in front of whatever
the user was looking at.

```wren
App.activate("calc")
```

### App.quit(id)

Quits the app the way its own **Quit** command would, and returns `null`.
The app gets its usual chance to ask about unsaved work, so the call waits
while that dialog is open. Asks for permission the first time.

```wren
App.quit("text")
```

### App.kill(id)

Closes the app at once, without asking about unsaved work, and returns
`null`. Prefer `App.quit`; use this for an app that won't respond.

```wren
App.kill("text")
```

### App.show(id)

Shows the app's window, opening the app if needed, and returns `null`. Only
windowed apps have windows. A wallpaper, screensaver or desktop game (the
full-screen kind: `kind` is `game` in `App.list()`) has none, so it aborts
with `KIND_MISMATCH`; start it with `App.launch` and stop it with
`App.quit`. The desktop games also come as windowed apps with their own ids,
such as `snake-app`.

```wren
App.show("calc")
```

### App.hide(id)

Hides the app's window without quitting it, and returns `null`. The app keeps
running. Windowed apps only; like `show`, it aborts with `KIND_MISMATCH` for a
wallpaper, screensaver or desktop game.

```wren
App.hide("calc")
```

### App.isVisible(id)

Returns `true` if the app's window is showing on the desktop, `false` if the
app is hidden or not running. A wallpaper, screensaver or desktop game has no
window; it is visible while it runs.

```wren
if (!App.isVisible("text")) System.print("Text is out of sight") //> Text is out of sight
```

### App.windows(id)

Returns a [List](help://wren:core:List) of the app's open windows, each a
[Win](help://wren:desktop:Win) you can read and move. An app with no windows
returns an empty list, as does a wallpaper, screensaver or desktop game,
which never has any.

```wren
for (w in App.windows("calc")) {
  System.print("%(w.title) at %(w.bounds)") //> Calc at [120, 80, 260, 320]
}
```

### App.windowCount(id)

Returns how many windows the app has open, as a [Num](help://wren:core:Num).
The same as `App.windows(id).count`, without building the `Win` objects.
Always `0` for a wallpaper, screensaver or desktop game.

```wren
System.print(App.windowCount("calc")) //> 1
System.print(App.windowCount("text")) //> 0
```

### App.tell(id, verb)

Calls a verb that takes no arguments and returns its result, or `null` if the
verb returns nothing. What comes back depends on the verb: a
[String](help://wren:core:String), [Num](help://wren:core:Num),
[Bool](help://wren:core:Bool), [List](help://wren:core:List) or
[Map](help://wren:core:Map). The [Scripting Reference](help://scripting-ref)
lists each app's verbs and what they return.

`verb` can also be one of the Standard Suite names, so
`App.tell("calc", "launch")` is `App.launch("calc")`.

When a verb changes something, the app's window is brought to the front
afterwards so the user can see the change. Verbs that only read (like Calc's
`display`) leave the windows alone.

```wren
var fiber = Fiber.new { App.tell("calc", "display") }
var shown = fiber.try()
if (fiber.error == null) System.print("Calc shows %(shown)") //> Calc shows 42
```

### App.tell(id, verb, args)

Calls a verb with arguments. `args` is a [Map](help://wren:core:Map) of the
verb's named arguments; the [Scripting Reference](help://scripting-ref) lists
them. Arguments are checked before the verb runs, and a missing or
wrongly-typed one aborts with `BAD_ARGS` and names the field.

```wren
var fiber = Fiber.new {
  for (key in ["6", "*", "7", "="]) App.tell("calc", "press", {"key": key})
  return App.tell("calc", "display")
}
var total = fiber.try()
System.print(fiber.error == null ? "6 * 7 = %(total)" : fiber.error) //> 6 * 7 = 42
```

### App.tell(id, verb, args, opts)

Like `App.tell(id, verb, args)`, with a [Map](help://wren:core:Map) of
options. Pass `null` for `args` if the verb takes none. Two options are
understood:

- `"timeout"` — a number of milliseconds. If the verb hasn't finished by then,
  the call aborts with `TIMEOUT` and the script moves on. The verb itself is
  not stopped; it finishes in the background.
- `"window"` — a window's id or title. That window is brought to the front
  first, so the verb acts on it instead of on the app's frontmost window. Use
  a `Win`'s `id` or `title` from `App.windows`. It doesn't apply to Standard
  Suite verbs; use the [Win](help://wren:desktop:Win) methods for those.

```wren
var fiber = Fiber.new {
  App.tell("calc", "evaluate", {"expression": "6*7"}, {"timeout": 5000})
}
var answer = fiber.try()
if (fiber.error != null) System.print("Calc didn't answer: %(fiber.error)")
```
