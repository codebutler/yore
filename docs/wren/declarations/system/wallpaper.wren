// import "system/wallpaper" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record DesktopLayerOptions {
  kind as "wallpaper" or "saver"
  pointer as "auto" or "none" or Null
  keys as Bool or Null
  background as Color or Null
}

// Content shown across the desktop: a wallpaper behind windows or a
// screensaver above them. A layer takes ordinary widgets, including a
// window's content without its frame. Wren canvases paint in their program's
// drawing thread.
class Wallpaper {
  // The visible windows, taskbar and desktop icons a visual can avoid, in
  // desktop pixels.
  static getObstacleRects() as List(of DesktopObstacleRect)

  // The visible windows, taskbar and desktop icons a visual can avoid, in
  // desktop pixels.
  static getObstacleRects(kinds as List(of "window" or "taskbar" or "icon")) as List(of DesktopObstacleRect)

  // Mounts `content` over the whole desktop as a `kind` layer. The content
  // fills it (give a Canvas `fill()`).
  static mountDesktopLayer(content as Widget, options as DesktopLayerOptions) as DesktopLayer
}

// One visible obstacle, with its bounds in desktop pixels.
class DesktopObstacleRect {
  // Which one it is, kept while it stays on the desktop (a window that moves
  // keeps its id).
  id as String

  // A window, the taskbar, or a desktop icon.
  kind as "window" or "taskbar" or "icon"

  // For a window, its frame widget's id — the one `Window.frameId()` reports
  // — so the window system can name it; null for anything else, and for a
  // window the renderer did not build as an application frame. A correlation
  // token only: it resolves nothing.
  frame as Num or Null

  // The left edge in desktop pixels.
  left as Num

  // The top edge in desktop pixels.
  top as Num

  // The right edge in desktop pixels.
  right as Num

  // The bottom edge in desktop pixels.
  bottom as Num
}

// A program's content shown full-desktop: a wallpaper behind the windows, or
// a screensaver over everything.
class DesktopLayer {
  // "wallpaper" or "saver".
  kind as "wallpaper" or "saver" // read-only

  // Whether it is on the desktop and not hidden.
  isVisible() as Bool

  // Shows it again after `hide()`.
  show()

  // Hides it, keeping what it holds (`show()` brings it back).
  hide()

  // Takes the layer off the desktop and disposes what it holds, including a
  // supplied Window. A Form follows its ordinary forced-disposal Unload; use
  // the Form's close() to wait for Unload before removing its content.
  dispose()
}
