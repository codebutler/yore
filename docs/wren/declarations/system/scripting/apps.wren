// import "system/scripting/apps" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record TellOptions {
  timeout as Num or Null
  window as String or Null
}

// Launches, arranges and controls other apps: the Standard Suite every app
// answers, and each app's own verbs.
class Apps {
  // Every app on the desktop: id, label, kind, category, icon, and whether it
  // is running.
  static list() as List(of AppInfo)

  // Whether an app with this id is installed.
  static exists(id as String) as Bool

  // Whether the app is running now (a window open, a tray icon, a service).
  static isRunning(id as String) as Bool

  // Starts the app: a windowed app shows its window; a wallpaper, screensaver
  // or game starts.
  static launch(id as String)

  // Launches the app if it is not running and brings a window of it to the
  // front.
  static activate(id as String)

  // Asks the app to quit, as its Quit menu would: it may ask to save first.
  static quit(id as String)

  // Ends the app at once, without asking it to save.
  static kill(id as String)

  // Shows the app's windows (a windowed app only: others abort with
  // KIND_MISMATCH).
  static show(id as String)

  // Hides the app's windows without quitting it (a windowed app only).
  static hide(id as String)

  // Whether a window of the app shows (a wallpaper, screensaver or game:
  // whether it runs).
  static isVisible(id as String) as Bool

  // The app's open windows, as AppWindow handles (none for a wallpaper,
  // screensaver or game).
  static windows(id as String) as List(of AppWindow)

  // How many windows the app has open.
  static windowCount(id as String) as Int

  // Calls a verb the app declares, with its arguments (a Map), and returns
  // the verb's answer.
  static tell(id as String, verb as String) as Any

  // Calls a verb the app declares, with its arguments (a Map), and returns
  // the verb's answer.
  static tell(id as String, verb as String, args as Any) as Any

  // Calls a verb the app declares, with its arguments (a Map), and returns
  // the verb's answer.
  static tell(id as String, verb as String, args as Any, options as TellOptions) as Any

  // Calls a verb that returns raw bytes, optionally passing JSON arguments
  // and a raw byte payload.
  static tellBin(id as String, verb as String) as Bytes

  // Calls a verb that returns raw bytes, optionally passing JSON arguments
  // and a raw byte payload.
  static tellBin(id as String, verb as String, args as Any) as Bytes

  // Calls a verb that returns raw bytes, optionally passing JSON arguments
  // and a raw byte payload.
  static tellBin(id as String, verb as String, args as Any, bytes as Bytes) as Bytes

  // Calls a verb that returns raw bytes, optionally passing JSON arguments
  // and a raw byte payload.
  static tellBin(id as String, verb as String, args as Any, bytes as Bytes, options as TellOptions) as Bytes

  // Calls a verb with a raw byte payload (and optional JSON arguments) and
  // returns its JSON answer.
  static tellBytes(id as String, verb as String, bytes as Bytes) as Any

  // Calls a verb with a raw byte payload (and optional JSON arguments) and
  // returns its JSON answer.
  static tellBytes(id as String, verb as String, bytes as Bytes, args as Any) as Any

  // Calls a verb with a raw byte payload (and optional JSON arguments) and
  // returns its JSON answer.
  static tellBytes(id as String, verb as String, bytes as Bytes, args as Any, options as TellOptions) as Any
}

// One app on the desktop, as `Apps.list` reports it.
class AppInfo {
  // Its id (`calc`).
  id as String

  // Its name as the Start menu shows it (`Calculator`).
  label as String

  // "app", "wallpaper" or "saver".
  kind as String

  // Its Start-menu category.
  category as String

  // Its icon's `px-*` class, if it has one.
  icon as String or Null

  // Whether it is running now.
  isRunning as Bool
}

// One window of an app, as Apps.windows hands it over: read where it is, move
// it, close it.
class AppWindow {
  // The id of the app it belongs to.
  app as String // read-only

  // Its id, stable while it is open.
  id as String // read-only

  // Its title.
  label as String // read-only

  // Its group, shared by the windows of one app cluster; null when it has
  // none.
  group as String or Null // read-only

  // Whether it is minimized.
  minimized as Bool // read-only

  // Whether it is rolled up to its titlebar (`collapse`).
  collapsed as Bool // read-only

  // Whether it is the active window.
  focused as Bool // read-only

  // Where it is: [left, top, width, height] in pixels.
  bounds as List(of Num) // read-only

  // Reads its properties again, now.
  refresh()

  // Changes its title.
  setTitle(title as String)

  // Moves and sizes it: [left, top, width, height] in pixels (kept on
  // screen).
  setBounds(bounds as List(of Num))

  // Closes it, as its close box would (the app may ask to save).
  close()

  // Brings it to the front and makes it the active window.
  focus()

  // Minimizes it.
  minimize()

  // Restores it from minimized and raises it.
  restore()

  // Rolls it up to its titlebar, as its titlebar's collapse does (nothing
  // when it already is).
  collapse()

  // Rolls it back down from its titlebar (nothing when it is not collapsed).
  expand()
}
