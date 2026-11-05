// import "gui/form" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record WindowFrameOptions {
  name as String
  label as String or Null
  labelSuffix as String or Null
  group as String or Null
  groupLead as Bool or Null
  mobileGroupStack as Bool or Null
  independentClose as Bool or Null
  mobileClusterSeparator as "subtle" or "strong" or Null
  minId as String or Null
  dockTo as String or Null
  dockSide as "left" or "right" or "top" or "bottom" or Null
  dockAlign as "start" or "center" or "end" or Null
  dockFitHeight as String or Bool or Null
  dockFitWidth as Bool or Null
  dialog as "alert" or "resizable" or "floating" or Null
  sheet as Bool or Null
  noResize as Bool or Null
  resizeY as Bool or Null
  noClose as Bool or Null
  noMinimize as Bool or Null
  noMaximize as Bool or Null
  noCollapse as Bool or Null
  noTitlebar as Bool or Null
  dragAnywhere as Bool or Null
  noActivate as Bool or Null
  noTaskButton as Bool or Null
  utility as Bool or Null
  compact as Bool or Null
  sticky as Bool or Null
  alwaysOnTop as Bool or Null
  minWidth as "content" or Num or Null
  minHeight as "content" or Num or Null
  aspectBody as String or Null
  document as Bool or Null
  documentIcon as String or Null
  paper as Bool or Null
  mobile as Bool or Null
  minimized as Bool or Null
  width as Num or Null
  height as Num or Null
  left as Num or Null
  top as Num or Null
}

record WindowOptions {
  frame as WindowFrameOptions
  document as Document or Null
}

// A window that loads once, shows (or shows as a dialog) and closes: build
// its content in its Load handler, show it with `show()`, or ask something
// with `showDialog()` — which waits for the answer `close(result)` gives.
// Both wait for Load to finish before the window appears (a Load handler may
// be async: it may wait for a file or a dialog), and a Load that fails leaves
// the form unshown. Its frame switches are the window's (`Form.new({"frame":
// {"noResize": true}})`). The close box closes it (Unload runs first). A
// closed form is done: make another to show it again.
class Form is Window {
  // Makes a form: `Form.new()`, or with frame switches (`{"frame": {"name":
  // "prefs", "noResize": true}}`).
  construct new()

  // Makes a form: `Form.new()`, or with frame switches (`{"frame": {"name":
  // "prefs", "noResize": true}}`).
  construct new(options as WindowOptions)

  // The widget behind the form's own content. Once set, the form's Click,
  // DoubleClick, MouseDown, MouseUp and MouseMove are that surface's own: a
  // press or pointer on a child belongs to the child, not the form.
  formSurface(widget as Widget) as Form

  // Loads the form: its Load handlers run, once, one after another, each
  // finishing (an async one included) before the next. `arg` is what they get
  // (showDialog's argument). Settles when the last has finished; a failing
  // handler fails the load ("Load failed"), and the ones after it do not run.
  load() as Form

  // Loads the form: its Load handlers run, once, one after another, each
  // finishing (an async one included) before the next. `arg` is what they get
  // (showDialog's argument). Settles when the last has finished; a failing
  // handler fails the load ("Load failed"), and the ones after it do not run.
  load(arg as Any) as Form

  // Whether the form is loaded (its Load has run and it is not closed).
  isLoaded() as Bool

  // Loads the form with `arg`, shows it as a dialog and waits: the answer is
  // what `close(result)` passed — null when the user closed it. It is a sheet
  // on the program's window, which it blocks; with no window to sheet onto, a
  // modal on the whole desktop. Like `show`, it goes to the window host of
  // `environment` (the program's, supplied for it), else of its owner's.
  showDialog() as Any

  // Loads the form with `arg`, shows it as a dialog and waits: the answer is
  // what `close(result)` passed — null when the user closed it. It is a sheet
  // on the program's window, which it blocks; with no window to sheet onto, a
  // modal on the whole desktop. Like `show`, it goes to the window host of
  // `environment` (the program's, supplied for it), else of its owner's.
  showDialog(arg as Any) as Any

  // Whether the form is shown as a dialog: from showDialog until it closes.
  isDialog() as Bool

  // Hides the form. It stays loaded: its controls keep their values.
  hide() as Form

  // Closes the form: its Unload handlers run, one after another, each
  // finishing (an async one included) before the next, then its window goes,
  // the way a window closes on its desktop (a dialog's sheet slides away). A
  // dialog's showDialog answers `result` (null when none is given). It always
  // closes: a failing handler does not stop the ones after it or the close,
  // and the call then fails ("Unload failed"). Called from inside its own
  // Unload, it answers at once. Handlers that finish at once close the form
  // before the call returns.
  close() as Form

  // Closes the form: its Unload handlers run, one after another, each
  // finishing (an async one included) before the next, then its window goes,
  // the way a window closes on its desktop (a dialog's sheet slides away). A
  // dialog's showDialog answers `result` (null when none is given). It always
  // closes: a failing handler does not stop the ones after it or the close,
  // and the call then fails ("Unload failed"). Called from inside its own
  // Unload, it answers at once. Handlers that finish at once close the form
  // before the call returns.
  close(result as Any) as Form

  // The form is loading: set it up here. It gets showDialog's argument. A
  // handler may be async: the form shows once it has finished.
  onLoad(fn as Fn(FormLoadEvent))

  // The form is closing (close(), or its close box). A handler may be async:
  // the window goes once it has finished.
  onUnload(fn as Fn(FormUnloadEvent))
}

// What a Form's Load event carries.
class FormLoadEvent(of T as Form) {
  // The form is loading: set it up here. It gets showDialog's argument. A
  // handler may be async: the form shows once it has finished.
  arg as Any

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Form's Unload event carries.
class FormUnloadEvent(of T as Form) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
