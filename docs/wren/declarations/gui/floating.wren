// import "gui/floating" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record OverlayOptions {
  dismissOnEscape as Bool or Null
  shadow as Bool or Null
  marker as "context-menu" or "desktop" or Null
  layer as "desktop" or "presentation" or "menu" or Null
}

record PopoverOptions {
  anchor as ScreenBounds
  boundary as ScreenBounds or Null
  dismissOnEscape as Bool or Null
  keyboard as "popover" or "opener" or Null
  content as Widget
  placement as "bottom-start" or "bottom-end" or "top-start" or "right-start" or "left-start" or "center" or Null
  matchWidth as Bool or Null
  band as "desktop" or "sticky" or "windowBase" or "alwaysOnTop" or "dockGuide" or "modal" or "taskbar" or "dialog" or "menu" or Null
  trigger as Widget or Null
}

record SurfaceOptions {
  shadow as Bool or Null
  marker as "context-menu" or "desktop" or Null
  layer as "desktop" or "presentation" or "menu" or Null
}

// A layer over the desktop, above every window — a full-screen canvas, a
// floating panel. `open()` puts it up; position it with `fixed()` and the
// edge offsets. A closed surface cannot open again.
class Surface is Widget {
  // Makes a surface that is not up yet.
  construct new()

  // Makes a surface that is not up yet.
  construct new(options as SurfaceOptions)

  // Puts the surface up on the desktop.
  open() as Surface

  // Takes the surface down and disposes it.
  close()
}

// A full-screen layer over the whole desktop (Quick Look, a picture viewer):
// a dimming backdrop and whatever panel it holds. A press on the backdrop
// itself, or Escape when `dismissOnEscape` is set, reports `onDismiss`; the
// program decides whether to close it.
class Overlay is Surface {
  // Makes a hidden overlay; `open()` shows it.
  construct new()

  // Makes a hidden overlay; `open()` shows it.
  construct new(options as OverlayOptions)

  // Dims the desktop behind it: the backdrop's opacity in light and in dark
  // mode, each 0 to 1.
  backdrop(light as Num, dark as Num) as Overlay

  // Runs when the backdrop itself is pressed (a press inside the panel is not
  // one).
  onBackdropPress(fn as Fn(PressSample))

  // Runs when the overlay is dismissed: its backdrop pressed, or Escape with
  // `dismissOnEscape`.
  onDismiss(fn as Fn(OverlayDismissEvent))
}

// A floating panel hung from a rectangle — a picker, a note, a small form. It
// closes on Escape and on a press outside it, and reports that with
// `onDismiss`. Open it with `openOverlay()` (or `openPopover`).
class Popover is Widget {
  // A popover showing `options.content`, hung from `options.anchor`.
  construct new(options as PopoverOptions)

  // Opens the popover on the desktop's floating layer (it must not be in a
  // tree).
  openOverlay() as Popover

  // Follow a moving anchor, constrained to a containing pane when supplied.
  anchor(anchor as ScreenBounds) as Popover

  // Follow a moving anchor, constrained to a containing pane when supplied.
  anchor(anchor as ScreenBounds, boundary as ScreenBounds) as Popover

  // Closes the popover.
  close()

  // Closes the popover.
  close(reason as "escape" or "outside" or "close")

  // The popover closed: Escape, a press outside it, or `close()`.
  onDismiss(fn as Fn(PopoverDismissEvent))
}

// What a Overlay's Dismiss event carries.
class OverlayDismissEvent(of T as Overlay) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Popover's Dismiss event carries.
class PopoverDismissEvent(of T as Popover) {
  // The popover closed: Escape, a press outside it, or `close()`.
  reason as "escape" or "outside" or "close"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
