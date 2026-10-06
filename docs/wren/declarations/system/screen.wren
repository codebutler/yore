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

  // The desktop's height, in pixels.
  static height() as Num

  // The size of one cell of the desktop's grid, in pixels.
  static cell() as Int

  // What stands on the desktop now: every window that is not minimized, the
  // taskbar and the desktop's icons, as rectangles.
  static obstacles() as List(of ScreenRect)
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
