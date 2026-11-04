// import "system/tray" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record TrayIconPatch {
  label as String or Null
  icon as String or Null
  menu as Menu or Null
  color as Color or Null
  attention as Bool or Null
  playing as Bool or Null
  equalizer as List(of Num) or Null
}

record TrayIconSpec {
  id as String
  label as String or Null
  icon as String or Null
  color as Color or Null
  attention as Bool or Null
  playing as Bool or Null
  equalizer as List(of Num) or Null
  menu as Menu or Null
}

// Puts an icon in the system tray: a running program's glyph beside the
// clock, with a menu and a click.
class Tray {
  // Puts an icon in the tray, or changes the one with this id (its handlers
  // stay).
  static add(spec as TrayIconSpec)

  // Whether an icon with this id is in the tray.
  static has(id as String) as Bool

  // How many icons the program has in the tray now (a TypeScript caller with
  // no program: how many the tray has).
  static count() as Int

  // Changes some of the icon's fields, if it is in the tray.
  static update(id as String, patch as TrayIconPatch)

  // Pulses the icon once (network traffic, a sync).
  static flashActivity(id as String)

  // Takes the icon out of the tray.
  static remove(id as String)

  // Draws the icon from pixels instead of its glyph: `rgba` is width × height
  // × 4 bytes; empty goes back to the glyph.
  static setPixels(id as String, width as Num, height as Num, rgba as Bytes)

  // Calls handler when the icon is clicked (replacing its click handler).
  static onClick(id as String, handler as Fn(TrayClickSample))

  // Calls handler when the icon is right-clicked (replacing its menu, if it
  // has one).
  static onContextMenu(id as String, handler as Fn(TrayContextSample))
}

// A click on a tray icon: where, which button, how many times, the keys held.
class TrayClickSample {
  // The retained tray control that owns the action, independent of its glyph.
  source as Num

  // Where the pointer was, from the screen's left edge.
  x as Num

  // Where the pointer was, from the screen's top edge.
  y as Num

  // Which button: 0 the main one.
  button as Num

  // 1 for a click, 2 for a double-click.
  clickCount as Num

  // What pressed it.
  pointerType as "mouse" or "touch" or "pen" or "unknown" or Null

  // The icon's box on the screen.
  bounds as TrayRect

  // Whether Ctrl was held.
  ctrl as Bool

  // Whether the Meta (⌘) key was held.
  meta as Bool

  // Whether Alt was held.
  alt as Bool

  // Whether Shift was held.
  shift as Bool

  // Its left edge.
  left as Num

  // Its top edge.
  top as Num

  // Its right edge.
  right as Num

  // Its bottom edge.
  bottom as Num

  // Its width.
  width as Num

  // Its height.
  height as Num
}

// A right-click on a tray icon: where, and the keys held.
class TrayContextSample {
  // Where the pointer was, from the screen's left edge.
  x as Num

  // Where the pointer was, from the screen's top edge.
  y as Num

  // The icon's left edge.
  left as Num

  // The icon's top edge.
  top as Num

  // The icon's right edge.
  right as Num

  // The icon's bottom edge.
  bottom as Num

  // The keys held.
  modifiers as TrayModifiers

  // The icon's box on the screen.
  bounds as TrayRect
}

// A box on the screen, in pixels (value-only samples delivered to tray
// owners; native events never cross the taskbar/app boundary).
class TrayRect {
  // Its left edge.
  left as Num

  // Its top edge.
  top as Num

  // Its right edge.
  right as Num

  // Its bottom edge.
  bottom as Num

  // Its width.
  width as Num

  // Its height.
  height as Num
}

// The keys held during a right-click.
class TrayModifiers {
  // Whether Shift was held.
  shift as Bool

  // Whether Alt was held.
  alt as Bool

  // Whether Ctrl was held.
  ctrl as Bool

  // Whether the Meta (⌘) key was held.
  meta as Bool
}
