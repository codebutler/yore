// import "gui/pictures" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record GlyphMetrics {
  box as Num
  icon as Num
  overlay as Num or Null
  overlayOffset as Num or Null
  inside as Num or Null
  badge as Num or Null
  accent as Num or Null
}

record GlyphOptions {
  isAlias as Bool or Null
  isShared as Bool or Null
  isSyncing as Bool or Null
  box as Num
  icon as Num
  overlay as Num or Null
  overlayOffset as Num or Null
  inside as Num or Null
  badge as Num or Null
  accent as Num or Null
}

// A surface a program draws on, one frame at a time.
class Canvas is Widget {
  // Makes an empty canvas.
  construct new()

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate as Bool

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate=(value as Bool)

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate() as Canvas

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate(on as Bool) as Canvas

  // Whether the canvas asks for a frame every display frame.
  getAnimate() as Bool

  // Asks for the picture again (a Paint, with no Update).
  refresh() as Canvas

  // Draws at a fixed `width`×`height` pixels, scaled to the canvas's laid-out
  // size (pixel art: pair it with `pixelated`). Without it the picture is as
  // big as the canvas, at the screen's resolution.
  backing(width as Num, height as Num) as Canvas

  // Promise that every pixel this canvas presents is fully opaque — a WebGL
  // context created with `alpha: false`, an emulator framebuffer. By default
  // a canvas is assumed to have transparent pixels, so a window containing
  // one never counts as covering the windows behind it. Only declare what is
  // true: a false claim freezes windows that are still visible.
  opaque() as Canvas

  // Promise that every pixel this canvas presents is fully opaque — a WebGL
  // context created with `alpha: false`, an emulator framebuffer. By default
  // a canvas is assumed to have transparent pixels, so a window containing
  // one never counts as covering the windows behind it. Only declare what is
  // true: a false claim freezes windows that are still visible.
  opaque(value as Bool) as Canvas

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused() as Canvas

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused(value as Bool) as Canvas

  // Captures the pointer: it disappears and moves report how far it moved (a
  // game's mouselook). Escape gives it back.
  requestPointerLock() as Canvas

  // Gives a captured pointer back.
  exitPointerLock() as Canvas

  // Whether the canvas has captured the pointer.
  isPointerLocked() as Bool

  // The canvas needs its picture: draw all of it with `e.painter`.
  onPaint(fn as Fn(CanvasPaintEvent))

  // A new frame is starting while the canvas animates: move things on by
  // `e.elapsed` seconds (Paint follows).
  onUpdate(fn as Fn(CanvasUpdateEvent))

  // The canvas captured the pointer, or gave it back.
  onPointerLockChange(fn as Fn(CanvasPointerLockChangeEvent))
}

// A file's or an app's picture, drawn by the host from a spec (an icon, an
// image, a composite) at explicit sizes, with its alias, shared and syncing
// badges. Filer's and the desktop's icons are Glyphs.
class Glyph is Widget {
  // A glyph of `spec` (null: none yet) at the sizes `options` gives (a 32px
  // box, a 24px icon by default).
  construct new()

  // A glyph of `spec` (null: none yet) at the sizes `options` gives (a 32px
  // box, a 24px icon by default).
  construct new(spec as String or GlyphComposite)

  // A glyph of `spec` (null: none yet) at the sizes `options` gives (a 32px
  // box, a 24px icon by default).
  construct new(spec as String or GlyphComposite, options as GlyphOptions)

  // Shows a `px-` icon by its name ("folder", "file"; "" for none) — the
  // simple picture `spec` also takes.
  iconName as String

  // Shows a `px-` icon by its name ("folder", "file"; "" for none) — the
  // simple picture `spec` also takes.
  iconName=(value as String)

  // Sets the glyph's sizes.
  glyphMetrics(metrics as GlyphMetrics) as Glyph

  // Shows a `px-` icon by its name ("folder", "file"; "" for none) — the
  // simple picture `spec` also takes.
  iconName(name as String) as Glyph

  // The icon's name when the picture is a plain `px-` icon, else "".
  getIconName() as String

  // Shows another picture (null: none).
  spec() as Glyph

  // Shows another picture (null: none).
  spec(value as String or GlyphComposite) as Glyph

  // Tints a monochrome icon in the text colour around it.
  inheritForeground() as Glyph

  // Tints a monochrome icon in the text colour around it.
  inheritForeground(value as Bool) as Glyph

  // Shows or hides the syncing badge.
  syncing(value as Bool) as Glyph
}

// A pixel icon from the desktop's glyph set ("folder", "play", …), tinted in
// the text colour.
class Icon is Widget {
  // Makes an icon showing the glyph `name` (a star when none is given).
  construct new()

  // Makes an icon showing the glyph `name` (a star when none is given).
  construct new(name as String)

  // Shows another glyph.
  name(value as String) as Icon

  // `name()` that follows a signal.
  bindName(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Icon
}

// A picture, from an address (a `/Home/…` path's URL, or a data: URL).
class Image is Widget {
  // Makes an image from an address, with the text that describes it.
  construct new()

  // Makes an image from an address, with the text that describes it.
  construct new(source as String)

  // Makes an image from an address, with the text that describes it.
  construct new(source as String, alt as String)

  // Sets the picture's address (null: none).
  source as String or Null

  // Sets the picture's address (null: none).
  source=(value as String or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Shows a picture file (a `/Home/…` path; null: none).
  file as String or Null

  // Shows a picture file (a `/Home/…` path; null: none).
  file=(value as String)

  // Sets how the picture fills the widget: "contain" (all of it shows),
  // "cover" (it fills, cropped) or "fill" (it stretches).
  fit as "contain" or "cover" or "fill"

  // Sets how the picture fills the widget: "contain" (all of it shows),
  // "cover" (it fills, cropped) or "fill" (it stretches).
  fit=(value as "contain" or "cover" or "fill" or Signal(of "contain" or "cover" or "fill") or Computed(of "contain" or "cover" or "fill") or (Fn() as "contain" or "cover" or "fill"))

  // Sets the picture's address (null: none).
  source() as Image

  // Sets the picture's address (null: none).
  source(value as String) as Image

  // The picture's address (null: none).
  getSource() as String or Null

  // Shows a picture file (a `/Home/…` path; null: none).
  file() as Image

  // Shows a picture file (a `/Home/…` path; null: none).
  file(path as String) as Image

  // The picture file shown, or null.
  getFile() as String or Null

  // Sets the text that describes the picture.
  alt(value as String) as Image

  // Sets how the picture fills the widget: "contain" (all of it shows),
  // "cover" (it fills, cropped) or "fill" (it stretches).
  fit(value as "contain" or "cover" or "fill") as Image

  // How the picture fills the widget ("contain" where none was set).
  getFit() as "contain" or "cover" or "fill"

  // Follows a signal with how the picture fills the widget.
  bindFit(signal as Signal(of "contain" or "cover" or "fill") or Computed(of "contain" or "cover" or "fill") or (Fn() as "contain" or "cover" or "fill")) as Image

  // Follows a signal with the picture's address.
  bindSource(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Image

  // The picture finished loading.
  onLoad(fn as Fn(ImageLoadEvent))

  // The picture could not be loaded.
  onError(fn as Fn(ImageErrorEvent))
}

// A lazily loaded picture that fits its box (pixel art stays crisp).
class Img is Image {
  // Makes an empty picture.
  construct new()

  // Shows the picture at `value` (null: none).
  src() as Img

  // Shows the picture at `value` (null: none).
  src(value as String) as Img

  // `src()` that follows a signal.
  bindSrc(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Img
}

// A picture, a surface to draw on and a container for other widgets. The
// drawing calls use the pen (`penColor`, `penWidth`, `textSize`) unless given
// a colour; `drawText` writes at the pen's position and moves it a line down.
// `onPaint` asks for the drawing when the box is first laid out, whenever it
// changes size, and on `refresh()`.
class PictureBox is Widget {
  // Makes an empty picture box with a border.
  construct new()

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture as String or Null

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture=(value as String)

  // Draws a border around the box (or, given false, none).
  bordered as Bool

  // Draws a border around the box (or, given false, none).
  bordered=(value as Bool)

  // Sets the pen's colour (null: the theme's foreground).
  penColor as Color or Null

  // Sets the pen's colour (null: the theme's foreground).
  penColor=(value as Color)

  // Sets how wide lines, boxes and circles draw, in pixels (at least 1).
  penWidth as Num

  // Sets how wide lines, boxes and circles draw, in pixels (at least 1).
  penWidth=(value as Num)

  // Sets the size `drawText` writes at, in pixels (at least 6).
  textSize as Num

  // Sets the size `drawText` writes at, in pixels (at least 6).
  textSize=(value as Num)

  // Sets where the next text goes, from the left, in pixels.
  penX as Num

  // Sets where the next text goes, from the left, in pixels.
  penX=(value as Num)

  // Sets where the next text goes, from the top, in pixels.
  penY as Num

  // Sets where the next text goes, from the top, in pixels.
  penY=(value as Num)

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture() as PictureBox

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture(path as String) as PictureBox

  // The picture file shown, or null.
  getPicture() as String or Null

  // Stretches the picture to fill the box (or, given false, fits it inside).
  stretch() as PictureBox

  // Stretches the picture to fill the box (or, given false, fits it inside).
  stretch(value as Bool) as PictureBox

  // Whether the picture is stretched to fill the box.
  isStretched() as Bool

  // Draws a border around the box (or, given false, none).
  bordered() as PictureBox

  // Draws a border around the box (or, given false, none).
  bordered(value as Bool) as PictureBox

  // Whether the box has a border.
  isBordered() as Bool

  // Sets the pen's colour (null: the theme's foreground).
  penColor() as PictureBox

  // Sets the pen's colour (null: the theme's foreground).
  penColor(value as Color) as PictureBox

  // The pen's colour, or null for the theme's foreground.
  getPenColor() as Color or Null

  // Sets how wide lines, boxes and circles draw, in pixels (at least 1).
  penWidth(value as Num) as PictureBox

  // How wide lines, boxes and circles draw, in pixels.
  getPenWidth() as Num

  // Sets the size `drawText` writes at, in pixels (at least 6).
  textSize(value as Num) as PictureBox

  // The size `drawText` writes at, in pixels.
  getTextSize() as Num

  // Sets where the next text goes, from the left, in pixels.
  penX(value as Num) as PictureBox

  // Where the next text goes, from the left, in pixels.
  getPenX() as Num

  // Sets where the next text goes, from the top, in pixels.
  penY(value as Num) as PictureBox

  // Where the next text goes, from the top, in pixels.
  getPenY() as Num

  // Clears everything drawn; the pen goes back to 0, 0.
  clear() as PictureBox

  // Draws a line (in the pen's colour, or the colour given); the pen moves to
  // its end.
  line(x1 as Num, y1 as Num, x2 as Num, y2 as Num) as PictureBox

  // Draws a line (in the pen's colour, or the colour given); the pen moves to
  // its end.
  line(x1 as Num, y1 as Num, x2 as Num, y2 as Num, color as Color) as PictureBox

  // Draws a rectangle's outline (in the pen's colour, or the colour given).
  box(x as Num, y as Num, width as Num, height as Num) as PictureBox

  // Draws a rectangle's outline (in the pen's colour, or the colour given).
  box(x as Num, y as Num, width as Num, height as Num, color as Color) as PictureBox

  // Fills a rectangle (in the pen's colour, or the colour given).
  fillBox(x as Num, y as Num, width as Num, height as Num) as PictureBox

  // Fills a rectangle (in the pen's colour, or the colour given).
  fillBox(x as Num, y as Num, width as Num, height as Num, color as Color) as PictureBox

  // Draws a circle's outline around (x, y) (in the pen's colour, or the
  // colour given).
  circle(x as Num, y as Num, radius as Num) as PictureBox

  // Draws a circle's outline around (x, y) (in the pen's colour, or the
  // colour given).
  circle(x as Num, y as Num, radius as Num, color as Color) as PictureBox

  // Fills a circle around (x, y) (in the pen's colour, or the colour given).
  fillCircle(x as Num, y as Num, radius as Num) as PictureBox

  // Fills a circle around (x, y) (in the pen's colour, or the colour given).
  fillCircle(x as Num, y as Num, radius as Num, color as Color) as PictureBox

  // Sets one pixel (in the pen's colour, or the colour given); the pen moves
  // there.
  point(x as Num, y as Num) as PictureBox

  // Sets one pixel (in the pen's colour, or the colour given); the pen moves
  // there.
  point(x as Num, y as Num, color as Color) as PictureBox

  // Writes text at the pen's position; the pen moves to the start of the next
  // line.
  drawText(text as String) as PictureBox

  // Asks for the drawing again (`onPaint`).
  refresh() as PictureBox

  // The box needs its drawing: it was first laid out, changed size, or
  // `refresh()` was called.
  onPaint(fn as Fn(PictureBoxPaintEvent))
}

// A line across the widget's box: horizontal, vertical, or diagonal down (top
// left to bottom right) or up (bottom left to top right).
class Line is Widget {
  // Makes a line that crosses its box that way (horizontally by default).
  construct new()

  // Makes a line that crosses its box that way (horizontally by default).
  construct new(direction as "horizontal" or "vertical" or "down" or "up")

  // Sets which way the line crosses its box.
  direction as "horizontal" or "vertical" or "down" or "up"

  // Sets which way the line crosses its box.
  direction=(value as "horizontal" or "vertical" or "down" or "up")

  // Sets the line's colour.
  strokeColor as Color

  // Sets the line's colour.
  strokeColor=(value as Color)

  // Sets the line's width, in pixels (at least 1).
  strokeWidth as Num

  // Sets the line's width, in pixels (at least 1).
  strokeWidth=(value as Num)

  // Sets which way the line crosses its box.
  direction(value as "horizontal" or "vertical" or "down" or "up") as Line

  // Which way the line crosses its box.
  getDirection() as "horizontal" or "vertical" or "down" or "up"

  // Sets the line's colour.
  strokeColor(value as Color) as Line

  // The line's colour.
  getStrokeColor() as Color

  // Sets the line's width, in pixels (at least 1).
  strokeWidth(value as Num) as Line

  // The line's width, in pixels.
  getStrokeWidth() as Num
}

// A drawn figure — rectangle, square, oval, circle, or a rounded rectangle or
// square — with a fill and an outline. The square kinds are centred in the
// widget's box; the outline is drawn inside it.
class Shape is Widget {
  // Makes a shape of that figure (a rectangle by default).
  construct new()

  // Makes a shape of that figure (a rectangle by default).
  construct new(figure as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare")

  // Sets the figure drawn.
  figure as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare"

  // Sets the figure drawn.
  figure=(value as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare")

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor as Color or Null

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor=(value as Color)

  // Sets the outline's colour (null: no outline).
  strokeColor as Color or Null

  // Sets the outline's colour (null: no outline).
  strokeColor=(value as Color)

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth as Num

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth=(value as Num)

  // Sets the figure drawn.
  figure(value as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare") as Shape

  // The figure drawn.
  getFigure() as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare"

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor() as Shape

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor(value as Color) as Shape

  // The inside's colour, or null when it is transparent.
  getFillColor() as Color or Null

  // Sets the outline's colour (null: no outline).
  strokeColor() as Shape

  // Sets the outline's colour (null: no outline).
  strokeColor(value as Color) as Shape

  // The outline's colour, or null when there is none.
  getStrokeColor() as Color or Null

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth(value as Num) as Shape

  // The outline's width, in pixels.
  getStrokeWidth() as Num
}

// A handheld toy with a 48×32 LCD and three buttons, A, B and C (Tama). Draw
// on its `screen` — a Canvas — and hear its buttons with `onAction`.
class LcdDevice is Box {
  // The device, its screen blank.
  construct new()

  // The 48×32 screen: a pixelated Canvas to draw on.
  screen() as Canvas

  // A button was pressed: "A", "B" or "C".
  onAction(fn as Fn(LcdDeviceActionEvent))
}

// The desktop assistant's animated character: a 64×64 sprite that plays
// gestures, dozes off, and moves its mouth to a speaking waveform (Butler).
class AssistantCharacter is Widget {
  // The character, awake and still.
  construct new()

  // Dozes off (true) or wakes up (false).
  asleep as Bool

  // Dozes off (true) or wakes up (false).
  asleep=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Dozes off (true) or wakes up (false).
  asleep() as AssistantCharacter

  // Dozes off (true) or wakes up (false).
  asleep(value as Bool) as AssistantCharacter

  // Whether it is asleep.
  isAsleep() as Bool

  // Follows a signal of whether it is asleep (see `asleep`).
  bindAsleep(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as AssistantCharacter

  // Plays a gesture ("wave", "think", …; null: none). Re-applying the same
  // gesture restarts its animation.
  gesture() as AssistantCharacter

  // Plays a gesture ("wave", "think", …; null: none). Re-applying the same
  // gesture restarts its animation.
  gesture(value as String) as AssistantCharacter

  // The speech waveform its mouth follows, as levels (null: silent).
  waveform() as AssistantCharacter

  // The speech waveform its mouth follows, as levels (null: silent).
  waveform(value as List(of Num)) as AssistantCharacter
}

// What a Canvas's Paint event carries.
class CanvasPaintEvent(of T as Canvas) {
  // Draws this frame of the canvas's picture (only during this event).
  painter as Painter

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Canvas's Update event carries.
class CanvasUpdateEvent(of T as Canvas) {
  // Seconds since the last Update (0 the first time).
  elapsed as Num

  // When this frame started, in milliseconds on the desktop's clock.
  now as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Canvas's PointerLockChange event carries.
class CanvasPointerLockChangeEvent(of T as Canvas) {
  // The canvas captured the pointer, or gave it back.
  locked as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Image's Load event carries.
class ImageLoadEvent(of T as Image) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Image's Error event carries.
class ImageErrorEvent(of T as Image) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a PictureBox's Paint event carries.
class PictureBoxPaintEvent(of T as PictureBox) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a LcdDevice's Action event carries.
class LcdDeviceActionEvent(of T as LcdDevice) {
  // A button was pressed: "A", "B" or "C".
  action as "A" or "B" or "C"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
