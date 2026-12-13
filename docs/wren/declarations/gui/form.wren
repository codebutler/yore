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
}
