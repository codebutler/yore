// import "gui/pictures" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record IconOptions {
  isAlias as Bool or Null
  isShared as Bool or Null
  isSyncing as Bool or Null
  shadow as Color or Null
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

  // Promise that every pixel this canvas presents is fully opaque — a WebGL
  // context created with `alpha: false`, an emulator framebuffer. By default
  // a canvas is assumed to have transparent pixels, so a window containing
  // one never counts as covering the windows behind it. Only declare what is
  // true: a false claim freezes windows that are still visible.
  opaque as Bool

  // Promise that every pixel this canvas presents is fully opaque — a WebGL
  // context created with `alpha: false`, an emulator framebuffer. By default
  // a canvas is assumed to have transparent pixels, so a window containing
  // one never counts as covering the windows behind it. Only declare what is
  // true: a false claim freezes windows that are still visible.
  opaque=(value as Bool)

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused as Bool

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused=(value as Bool)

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

  // Resolves once the canvas is shown and has drawn the picture last asked
  // for: every `refresh` (and resize) so far has been answered by a finished
  // Paint, and that frame is on screen.
  whenPainted()

  // Draws at a fixed `width`×`height` pixels, scaled to the canvas's laid-out
  // size (pixel art: pair it with `pixelated`). Without it the picture is as
  // big as the canvas, at the screen's resolution.
  backing(width as Num, height as Num) as Canvas

  // Whether a fixed backing scales up in sharp pixels (`pixelated`).
  isPixelated() as Bool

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

  // Whether the canvas promised that every pixel it presents is fully opaque
  // (`opaque`).
  isOpaque() as Bool

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused() as Canvas

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused(value as Bool) as Canvas

  // Whether the canvas keeps the keyboard when its window's frame is clicked
  // (`keepFocused`).
  isKeepFocused() as Bool

  // Captures the pointer: it disappears and moves report how far it moved (a
  // game's mouselook). Escape gives it back.
  requestPointerLock() as Canvas

  // Gives a captured pointer back.
  exitPointerLock() as Canvas

  // Whether the canvas has captured the pointer.
  isPointerLocked() as Bool

  // Text committed by an input method, or its provisional composition, while
  // this canvas owns keyboard focus. Physical keys arrive through
  // onKeyStroke.
  onTextInput(fn as Fn(CanvasTextInput))

  // The canvas needs its picture: draw all of it with `e.painter`.
  onPaint(fn as Fn(CanvasPaintEvent))

  // A new frame is starting while the canvas animates: move things on by
  // `e.elapsed` seconds (Paint follows).
  onUpdate(fn as Fn(CanvasUpdateEvent))

  // The canvas captured the pointer, or gave it back.
  onPointerLockChange(fn as Fn(CanvasPointerLockChangeEvent))
}

// A desktop icon. A name alone makes a small symbol tinted in the text
// colour; a spec with metrics makes a file or app picture with composites and
// badges.
class Icon is Widget {
  // A small named icon by default; `options` selects a composed picture.
  construct new()

  // A small named icon by default; `options` selects a composed picture.
  construct new(spec as String or GlyphComposite)

  // A small named icon by default; `options` selects a composed picture.
  construct new(spec as String or GlyphComposite, options as IconOptions)

  // Shows a small text-coloured icon by name.
  name as String

  // Shows a small text-coloured icon by name.
  name=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The named icon in either look (setting it replaces a composite picture).
  iconName as String

  // The named icon in either look (setting it replaces a composite picture).
  iconName=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Draws a text-coloured symbol or a composed file/app picture.
  look as "symbol" or "picture"

  // Draws a text-coloured symbol or a composed file/app picture.
  look=(value as "symbol" or "picture")

  // Sets the sizes of a composed icon.
  metrics as IconMetrics or Null

  // Sets the sizes of a composed icon.
  metrics=(value as IconMetrics)

  // Tints the main symbol in the surrounding text colour.
  inheritForeground as Bool or Null

  // Tints the main symbol in the surrounding text colour.
  inheritForeground=(value as Bool)

  // Changes the picture's shadow without replacing its artwork or badges.
  pictureShadow as Color or Null

  // Changes the picture's shadow without replacing its artwork or badges.
  pictureShadow=(value as Color or Null)

  // Shows or hides the syncing badge.
  syncing as Bool

  // Shows or hides the syncing badge.
  syncing=(value as Bool)

  // Shows a small text-coloured icon by name.
  name(value as String) as Icon

  // The small icon's name ("" when showing a composed picture).
  getName() as String

  // The named icon in either look (setting it replaces a composite picture).
  iconName(value as String) as Icon

  // `iconName()` that follows a signal.
  bindIconName(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Icon

  // The icon's name when its picture is a plain named icon, else "".
  getIconName() as String

  // Draws a text-coloured symbol or a composed file/app picture.
  look(value as "symbol" or "picture") as Icon

  // Whether this is a small symbol or a composed picture.
  getLook() as "symbol" or "picture"

  // `name()` that follows a signal.
  bindName(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Icon

  // Sets the sizes of a composed icon.
  metrics(value as IconMetrics) as Icon

  // The sizes of the composed picture, or null while the icon is a small
  // symbol.
  getMetrics() as IconMetrics or Null

  // Shows an icon, image or composite picture (null: none).
  spec() as Icon

  // Shows an icon, image or composite picture (null: none).
  spec(value as String or GlyphComposite) as Icon

  // Tints the main symbol in the surrounding text colour.
  inheritForeground() as Icon

  // Tints the main symbol in the surrounding text colour.
  inheritForeground(value as Bool) as Icon

  // Whether the composed picture's main symbol takes the text colour, or null
  // where that was never set.
  isInheritForeground() as Bool or Null

  // Changes the picture's shadow without replacing its artwork or badges.
  pictureShadow() as Icon

  // Changes the picture's shadow without replacing its artwork or badges.
  pictureShadow(value as Color) as Icon

  // The composed picture's shadow colour, or null where it has none.
  getPictureShadow() as Color or Null

  // Shows or hides the syncing badge.
  syncing(value as Bool) as Icon

  // Whether the composed picture shows the syncing badge (false while the
  // icon is a small symbol).
  isSyncing() as Bool
}

// A picture, from an address (a file path's URL, or a data: URL), or from a
// picture file (`file`). `lazy()` loads it only once it is near the view.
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
  source=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Shows a picture file (a file's path; null: none), read through the files
  // of the host it is shown on.
  file as String or Null

  // Shows a picture file (a file's path; null: none), read through the files
  // of the host it is shown on.
  file=(value as String or Null)

  // Loads the picture only once it is near the view (or, given false, at
  // once).
  lazy as Bool

  // Loads the picture only once it is near the view (or, given false, at
  // once).
  lazy=(value as Bool)

  // Sets the text that describes the picture.
  alt as String

  // Sets the text that describes the picture.
  alt=(value as String)

  // Sets how the picture fills the widget: "contain" (all of it shows, as
  // large as fits), "scale-down" (the same, but never larger than the picture
  // itself), "cover" (it fills, cropped) or "fill" (it stretches).
  fit as "contain" or "scale-down" or "cover" or "fill"

  // Sets how the picture fills the widget: "contain" (all of it shows, as
  // large as fits), "scale-down" (the same, but never larger than the picture
  // itself), "cover" (it fills, cropped) or "fill" (it stretches).
  fit=(value as "contain" or "scale-down" or "cover" or "fill" or Signal(of "contain" or "scale-down" or "cover" or "fill") or Computed(of "contain" or "scale-down" or "cover" or "fill") or (Fn() as "contain" or "scale-down" or "cover" or "fill"))

  // Sets the picture's address (null: none).
  source() as Image

  // Sets the picture's address (null: none).
  source(value as String) as Image

  // The picture's address (null: none).
  getSource() as String or Null

  // Shows a picture file (a file's path; null: none), read through the files
  // of the host it is shown on.
  file() as Image

  // Shows a picture file (a file's path; null: none), read through the files
  // of the host it is shown on.
  file(path as String) as Image

  // The picture file shown, or null.
  getFile() as String or Null

  // Loads the picture only once it is near the view (or, given false, at
  // once).
  lazy() as Image

  // Loads the picture only once it is near the view (or, given false, at
  // once).
  lazy(value as Bool) as Image

  // Whether the picture loads only once it is near the view.
  isLazy() as Bool

  // Sets the text that describes the picture.
  alt(value as String) as Image

  // The text that describes the picture ("" for none).
  getAlt() as String

  // Sets how the picture fills the widget: "contain" (all of it shows, as
  // large as fits), "scale-down" (the same, but never larger than the picture
  // itself), "cover" (it fills, cropped) or "fill" (it stretches).
  fit(value as "contain" or "scale-down" or "cover" or "fill") as Image

  // How the picture fills the widget ("contain" where none was set).
  getFit() as "contain" or "scale-down" or "cover" or "fill"

  // Follows a signal with how the picture fills the widget.
  bindFit(signal as Signal(of "contain" or "scale-down" or "cover" or "fill") or Computed(of "contain" or "scale-down" or "cover" or "fill") or (Fn() as "contain" or "scale-down" or "cover" or "fill")) as Image

  // Follows a signal with the picture's address.
  bindSource(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Image

  // The picture finished loading.
  onLoad(fn as Fn(ImageLoadEvent))

  // The picture could not be loaded.
  onError(fn as Fn(ImageErrorEvent))
}

// A drawn figure — rectangle, square, oval, circle, or a rounded rectangle or
// square — with a fill and an outline, or a line across the widget's box
// (`horizontalLine`, `verticalLine`, `diagonalDown` from top left to bottom
// right, `diagonalUp` from bottom left to top right), drawn in the outline's
// colour and width. The square kinds are centred in the widget's box; the
// outline is drawn inside it.
class Shape is Widget {
  // Makes a shape of that figure (a rectangle by default).
  construct new()

  // Makes a shape of that figure (a rectangle by default).
  construct new(figure as "square" or "rectangle" or "oval" or "circle" or "roundedRectangle" or "roundedSquare" or "horizontalLine" or "verticalLine" or "diagonalDown" or "diagonalUp")

  // Sets the figure drawn.
  figure as "square" or "rectangle" or "oval" or "circle" or "roundedRectangle" or "roundedSquare" or "horizontalLine" or "verticalLine" or "diagonalDown" or "diagonalUp"

  // Sets the figure drawn.
  figure=(value as "square" or "rectangle" or "oval" or "circle" or "roundedRectangle" or "roundedSquare" or "horizontalLine" or "verticalLine" or "diagonalDown" or "diagonalUp")

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor as Color or Null

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor=(value as Color or Null)

  // Sets the outline's colour (null: no outline).
  strokeColor as Color or Null

  // Sets the outline's colour (null: no outline).
  strokeColor=(value as Color or Null)

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth as Num

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth=(value as Num)

  // Sets the figure drawn.
  figure(value as "square" or "rectangle" or "oval" or "circle" or "roundedRectangle" or "roundedSquare" or "horizontalLine" or "verticalLine" or "diagonalDown" or "diagonalUp") as Shape

  // The figure drawn.
  getFigure() as "square" or "rectangle" or "oval" or "circle" or "roundedRectangle" or "roundedSquare" or "horizontalLine" or "verticalLine" or "diagonalDown" or "diagonalUp"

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

// The desktop assistant's animated character: a 64×64 sprite that plays
// gestures, dozes off, and moves its mouth to a speaking waveform (Butler).
class AssistantCharacter is Widget {
  // The character, awake and still.
  construct new()

  // Dozes off (true) or wakes up (false).
  asleep as Bool

  // Dozes off (true) or wakes up (false).
  asleep=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // The unsigned byte speech waveform its mouth follows (null: silent).
  waveform as List(of Num) or Null

  // The unsigned byte speech waveform its mouth follows (null: silent).
  waveform=(value as List(of Num) or Null)

  // Dozes off (true) or wakes up (false).
  asleep() as AssistantCharacter

  // Dozes off (true) or wakes up (false).
  asleep(value as Bool) as AssistantCharacter

  // Whether it is asleep.
  isAsleep() as Bool

  // Follows a signal of whether it is asleep.
  bindAsleep(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as AssistantCharacter

  // Plays a gesture; null stops it. Repeating the gesture restarts it.
  gesture() as AssistantCharacter

  // Plays a gesture; null stops it. Repeating the gesture restarts it.
  gesture(value as "blink" or "nod" or "shake" or "wave" or "celebrate" or "sad" or "surprised" or "confused" or "think" or "listen" or "process" or "announce" or "magic" or "idle" or "show" or "hide" or "gesture-left" or "gesture-right" or "gesture-up" or "gesture-down") as AssistantCharacter

  // The unsigned byte speech waveform its mouth follows (null: silent).
  waveform() as AssistantCharacter

  // The unsigned byte speech waveform its mouth follows (null: silent).
  waveform(value as List(of Num)) as AssistantCharacter

  // The speech waveform its mouth follows, or null while it is silent.
  getWaveform() as List(of Num) or Null
}

// Text values delivered to a focused canvas independently of physical keys.
class CanvasTextInput(of T as Canvas) {
  // A committed text value, ready for insertion.
  type as String

  // Text committed by the input method.
  text as String or Null

  // Caret position within the provisional text, in UTF-16 units.
  start as Num or Null

  // Selected length after the caret, in UTF-16 units.
  length as Num or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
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

// The sizes of a composed icon, in pixels.
class IconMetrics {
  // The square occupied by the icon.
  box as Num

  // The main picture inside the square.
  icon as Num

  // A file type mark over the picture.
  overlay as Num or Null

  // How far the file type mark sits from the picture's corner.
  overlayOffset as Num or Null

  // A symbol inside a folder.
  inside as Num or Null

  // A badge in the corner (an alias arrow, a share mark).
  badge as Num or Null

  // A small accent mark on the picture.
  accent as Num or Null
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
