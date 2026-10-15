// import "system/screen" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The desktop a program runs on: how big it is, the grid it is laid out on,
// and what stands on it — the windows, the taskbar and the icons a wallpaper
// draws around.
class Screen {
  // The desktop's width, in pixels.
  static width() as Num

  // Whether this desktop is using the phone layout. Unlike width, this
  // follows the desktop's mobile mode, including its manual override.
  static mobile() as Bool

  // The desktop's height, in pixels.
  static height() as Num

  // The size of one cell of the desktop's grid, in pixels.
  static cell() as Int

  // What stands on the desktop now: every window that is not minimized, the
  // taskbar and the desktop's icons, as rectangles.
  static obstacles() as List(of ScreenRect)

  // Calls handler with the pointer's presses, releases and moves anywhere on
  // the desktop, until the program ends.
  static onPointer(handler as Fn(ScreenPointerEvent))

  // Takes right clicks on the bare desktop: calls handler with each, and the
  // desktop's menu does not open for them, until the program ends.
  static onRightClick(handler as Fn(ScreenRightClickEvent))
}

// Something standing on the desktop, in pixels from its top-left corner.
class ScreenRect {
  // Its left edge, in pixels from the desktop's left.
  left as Num

  // Its top edge, in pixels from the desktop's top.
  top as Num

  // How wide it is, in pixels.
  width as Num

  // How tall it is, in pixels.
  height as Num

  // Which one it is, the same each time it is asked for while it stays on the
  // desktop (a window that moves keeps its id).
  id as String

  // A window, the taskbar, or a desktop icon.
  kind as "window" or "taskbar" or "icon"

  // The app's window it is, to act on (`collapse`, `setBounds`); null for the
  // taskbar, an icon, or a window of no app (a dialog's).
  window as AppWindow or Null
}

// The pointer on the desktop, as Screen.onPointer reports it.
class ScreenPointerEvent {
  // It went down, moved, came up, clicked, left the desktop, or was
  // cancelled.
  phase as "down" or "move" or "up" or "cancel" or "click" or "leave"

  // The button that went down or up (null for a move).
  button as "left" or "middle" or "right" or Null

  // The buttons held down.
  buttons as List(of "left" or "middle" or "right")

  // Stable pointer identity during one gesture.
  pointerId as Num

  // The physical pointer family, if the host reports it.
  pointerType as "mouse" or "touch" or "pen" or "unknown"

  // The host's click count for this transition, or 0 if unavailable.
  detail as Num

  // Where it is, in pixels from the desktop's left.
  x as Num

  // Where it is, in pixels from the desktop's top.
  y as Num

  // Over a window, the taskbar or an icon (what `obstacles` lists) rather
  // than the bare desktop.
  overChrome as Bool

  // Whether Shift was held.
  shift as Bool

  // Whether Control was held.
  ctrl as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Meta (Command) was held.
  meta as Bool
}

// A right click on the bare desktop, as Screen.onRightClick reports it.
class ScreenRightClickEvent {
  // Where it was, in pixels from the desktop's left.
  x as Num

  // Where it was, in pixels from the desktop's top.
  y as Num

  // Whether Shift was held.
  shift as Bool

  // Whether Control was held.
  ctrl as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Meta (Command) was held.
  meta as Bool
}
