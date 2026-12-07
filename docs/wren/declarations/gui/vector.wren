// import "gui/vector" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record VectorCanvasPngOptions {
  scale as Num or Null
  region as VectorCanvasBounds or Null
}

// Vector drawing: `VectorCanvas`, a scene of shapes given as values — drawn
// crisp at any size, with an overlay of handles, hit-tested presses and
// SVG/PNG export.
class Vector {
  // A text shape's `value` and `styled` parts from runs
  // (sdk/gui/styled-text.ts): bold, italic, underline, strike-through,
  // colour, opacity and size. A run's link, inline icon, background, font or
  // baseline shift is refused — a drawing has no place for them.
  static text(content as String or Run or List(of String or Run)) as VectorCanvasTextContent
}

// A vector drawing: rectangles, ellipses, lines, paths, images and text,
// given as a scene of values and drawn crisp at any size. An overlay of
// outlines and handles sits above the artwork, presses report the shape or
// handle under the pointer, and the artwork exports as SVG or PNG. Burst is
// built on it.
class VectorCanvas is Widget {
  // A canvas showing a scene (an empty 640×480 one if none is given).
  construct new()

  // A canvas showing a scene (an empty 640×480 one if none is given).
  construct new(state as VectorCanvasState)

  // Shows a scene: its size, artwork, overlay, cursor and any open text
  // field.
  scene as VectorCanvasState

  // Shows a scene: its size, artwork, overlay, cursor and any open text
  // field.
  scene=(value as VectorCanvasState)

  // Shows a scene: its size, artwork, overlay, cursor and any open text
  // field.
  scene(state as VectorCanvasState) as VectorCanvas

  // The scene showing.
  getScene() as VectorCanvasState

  // Where the shape with this key is drawn, in scene units (null: no such
  // shape, or not shown).
  measureNode(key as String) as VectorCanvasBounds or Null

  // The artwork as an SVG document (theme colours written as they paint now).
  exportSvg() as String

  // The artwork as PNG bytes, at `scale` pixels per unit, optionally one
  // region of it.
  exportPng() as Bytes

  // The artwork as PNG bytes, at `scale` pixels per unit, optionally one
  // region of it.
  exportPng(options as VectorCanvasPngOptions) as Bytes

  // A pointer went down, moved, came up or was lost over the scene: where,
  // which buttons and modifiers, and the overlay handle under it.
  onVectorPointer(fn as Fn(VectorCanvasPointerSample))

  // The scene was double-clicked.
  onVectorDoubleClick(fn as Fn(VectorCanvasDoubleClick))

  // The open text field closed: the shape's key, its text, and how the edit
  // ended.
  onTextEdit(fn as Fn(VectorCanvasTextEdit))
}

// A text shape's words and their styling, from styled runs.
class VectorCanvasTextContent {
  // The words, plain (a newline starts a line).
  value as String

  // Their bold, italic, underlined, struck, coloured or sized parts.
  styled as StyledTextState or Null
}

// One shape of a vector scene.
class VectorCanvasNode {
  // The node's kind: "group", "rectangle", "ellipse", "line", "path", "image"
  // or "text".
  kind as String

  // A group's shapes, back to front.
  children as List(of VectorCanvasNode) or Null

  // A key of the caller's: pointer samples and `measureNode` name the shape
  // by it.
  key as String or Null

  // A handle the shape stands for (a selection handle in an overlay).
  hit as VectorCanvasHit or Null

  // How the shape is filled.
  paint as VectorCanvasPaint or Null

  // The shape's outline.
  stroke as VectorCanvasStroke or Null

  // Effects on the shape, in order.
  effects as List(of VectorCanvasEffect) or Null

  // How opaque the shape is, 0 to 1.
  opacity as Num or Null

  // The shape's transform.
  transform as VectorCanvasTransform or Null

  // The left edge (a rectangle's or an image's), or a text's anchor x.
  x as Num or Null

  // The top edge (a rectangle's or an image's), or a text's baseline y.
  y as Num or Null

  // A rectangle's or an image's width.
  width as Num or Null

  // A rectangle's or an image's height.
  height as Num or Null

  // A rectangle's corner radius.
  radius as Num or Null

  // An ellipse's centre, x.
  cx as Num or Null

  // An ellipse's centre, y.
  cy as Num or Null

  // An ellipse's horizontal radius.
  radiusX as Num or Null

  // An ellipse's vertical radius.
  radiusY as Num or Null

  // A line's start, x.
  x1 as Num or Null

  // A line's start, y.
  y1 as Num or Null

  // A line's end, x.
  x2 as Num or Null

  // A line's end, y.
  y2 as Num or Null

  // A path's points, with their curve handles.
  points as List(of VectorCanvasPathPoint) or Null

  // A path's straight-edged rings (each closed).
  rings as List(of List(of VectorCanvasPoint)) or Null

  // The path's last point joins its first.
  closed as Bool or Null

  // Overlapping parts are filled by the even-odd rule (holes) instead of
  // nonzero.
  evenOdd as Bool or Null

  // An image's address (a data: URL, or one the desktop serves).
  source as String or Null

  // A text's words (a newline starts a line).
  value as String or Null

  // A text's font family (CSS).
  fontFamily as String or Null

  // A text's size, in scene units.
  fontSize as Num or Null

  // A text's weight (400 normal, 700 bold).
  fontWeight as Num or Null

  // How a text sits on its anchor: "left" (default), "center" or "right".
  alignment as "left" or "right" or "center" or Null

  // A text's line height, as a multiple of its size.
  lineHeight as Num or Null

  // Where a text's `y` is: "em-top" (default) — the first baseline is one
  // font size below it, SVG's convention; "line-top" — the top of the first
  // line, its baseline the font's ascent below. A box read back with
  // `measureNode` is a "line-top" text's own `x`/`y`, so storing it and
  // drawing from it keeps the text in place.
  verticalOrigin as "em-top" or "line-top" or Null

  // Bold, italic, underlined, struck-through, coloured or sized parts of the
  // text: runs (sdk/gui/styled-text.ts) lowered by `vectorText`
  // (`Vector.text` in Wren). A run's link, icon, background, font or baseline
  // shift is refused.
  styled as StyledTextState or Null
}

// A vector scene: its size, its shapes, an overlay of handles, and an open
// text field.
class VectorCanvasState {
  // The scene's width, in pixels.
  width as Num

  // The scene's height, in pixels.
  height as Num

  // Optional logical coordinates independent of the painted pixel size.
  viewBox as VectorCanvasBounds or Null

  // The artwork, back to front (export writes it).
  content as List(of VectorCanvasNode)

  // Selection outlines and handles, drawn above the artwork (never exported).
  overlay as List(of VectorCanvasNode)

  // The pointer's look over the scene.
  cursor as "default" or "crosshair" or "grab" or "grabbing" or "zoom-in" or "zoom-out" or "move" or "copy" or "pointer" or "text" or Null

  // A text field editing a text shape in place.
  textEditor as VectorCanvasTextEditor or Null

  // `checker` (default): the artwork at its own size on a transparency
  // checkerboard, flush at the widget's top-left — the host supplies any
  // backdrop and scrolling (Burst hosts it on an `Artboard`). `plain`: no
  // checkerboard, stretched to the widget.
  appearance as "plain" or "checker" or Null
}

// A rectangle in scene units.
class VectorCanvasBounds {
  // Its left edge.
  x as Num

  // Its top edge.
  y as Num

  // Its width.
  width as Num

  // Its height.
  height as Num
}

// A pointer pressed, moved, released or lost over the scene, in scene units.
class VectorCanvasPointerSample(of T as VectorCanvas) {
  // "down", "move", "up" or "cancel".
  phase as "down" or "move" or "up" or "cancel"

  // Where, x (scene units).
  x as Num

  // Where, y (scene units).
  y as Num

  // Which pointer (one per finger or pen).
  pointerId as Num

  // "mouse", "touch", "pen" or "unknown".
  pointerType as "mouse" or "touch" or "pen" or "unknown"

  // The button that changed: 0 primary, 1 middle, 2 secondary.
  button as Num

  // The buttons held, as bits (1 primary, 2 secondary, 4 middle).
  buttons as Num

  // A pen's pressure, 0 to 1.
  pressure as Num

  // The modifier keys held.
  modifiers as VectorCanvasModifiers

  // The overlay hit target under the pointer, or null.
  hit as VectorCanvasHit or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A double-click on the scene, in scene units.
class VectorCanvasDoubleClick(of T as VectorCanvas) {
  // Where, x (scene units).
  x as Num

  // Where, y (scene units).
  y as Num

  // The button: 0 primary.
  button as Num

  // The modifier keys held.
  modifiers as VectorCanvasModifiers

  // The overlay hit target under the pointer, or null.
  hit as VectorCanvasHit or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// An in-place text edit ended.
class VectorCanvasTextEdit(of T as VectorCanvas) {
  // The edited text shape's key.
  key as String

  // The text as the user left it.
  text as String

  // How it ended: "enter" (commit), "escape" (cancel) or "blur" (a click
  // elsewhere).
  reason as "enter" or "escape" or "blur"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A hit target an overlay shape stands for: what a press on it grabs.
class VectorCanvasHit {
  // The target's key (a handle's name, "nw", "rotate"…).
  key as String

  // What the target is.
  kind as "rotate" or "handle" or "anchor" or "control"

  // A curve control point's handle.
  hpt as VectorCanvasHandleRef or Null

  // A path anchor's index.
  anchor as Num or Null
}

// How a vector shape is filled: one colour (`solid`), a gradient along an
// angle (`linear-gradient`) or out from its centre (`radial-gradient`), or
// not at all (`none`). A theme colour stays live: it follows the accent and
// the colour scheme without the scene being rebuilt, and export (SVG/PNG)
// writes the colour it paints now.
class VectorCanvasPaint {
  // "solid", "linear-gradient", "radial-gradient" or "none".
  type as String

  // A solid fill's colour.
  color as Color or Null

  // A linear gradient's direction, in degrees (90: left to right).
  angle as Num or Null

  // A gradient's colours, by offset.
  stops as List(of VectorCanvasColorStop) or Null
}

// A shape's outline.
class VectorCanvasStroke {
  // The outline's colour.
  color as Color

  // Its width, in scene units.
  width as Num

  // Where it sits on the shape's edge: "center" (default), "inside" or
  // "outside".
  alignment as "center" or "inside" or "outside" or Null

  // How open ends finish: "butt" (default), "round" or "square".
  cap as "butt" or "round" or "square" or Null

  // How corners join: "miter" (default), "round" or "bevel".
  join as "miter" or "round" or "bevel" or Null

  // Dash and gap lengths, repeating (none: a solid line).
  dash as List(of Num) or Null
}

// A visual effect on a shape: a drop/inner shadow, a glow, a bevel, a blur,
// or a colour adjustment.
class VectorCanvasEffect {
  // "shadow", "glow", "bevel", "blur" or "adjust".
  type as String

  // A shadow's or glow's colour.
  color as Color or Null

  // How far a shadow or glow spreads, or a blur's radius.
  blur as Num or Null

  // A shadow's horizontal offset.
  dx as Num or Null

  // A shadow's vertical offset.
  dy as Num or Null

  // Cast the shadow inside the shape instead of behind it.
  inner as Bool or Null

  // Bevel style: "inner" (default, raised inner rim), "outer" (raised outer
  // rim) or "inset" (sunken inner rim).
  mode as "inner" or "outer" or "inset" or Null

  // The bevel rim's thickness, in scene units.
  depth as Num or Null

  // How softly the bevel rim blends, in scene units.
  soft as Num or Null

  // Light source angle, in degrees (135: top-left).
  angle as Num or Null

  // A blur's radius.
  amount as Num or Null

  // An adjustment's brightness (1: unchanged).
  brightness as Num or Null

  // An adjustment's contrast (1: unchanged).
  contrast as Num or Null

  // An adjustment's saturation (1: unchanged).
  saturation as Num or Null
}

// A shape's transform: a rotation about a point, or a scale from one.
class VectorCanvasTransform {
  // "rotate" or "scale".
  type as String

  // A rotation's angle, in degrees clockwise.
  degrees as Num or Null

  // The rotation's centre, x.
  cx as Num or Null

  // The rotation's centre, y.
  cy as Num or Null

  // The point a scale is from, x.
  x as Num or Null

  // The point a scale is from, y.
  y as Num or Null

  // The horizontal factor.
  sx as Num or Null

  // The vertical factor.
  sy as Num or Null
}

// A point of a path, with its curve handles (relative to the point).
class VectorCanvasPathPoint {
  // The point's x.
  x as Num

  // The point's y.
  y as Num

  // The handle the curve arrives along, as [dx, dy].
  handleIn as List(of Num) or Null

  // The handle the curve leaves along, as [dx, dy].
  handleOut as List(of Num) or Null
}

// A point of a polygon ring.
class VectorCanvasPoint {
  // The point's x.
  x as Num

  // The point's y.
  y as Num
}

// An in-place text field over the scene, editing a text shape.
class VectorCanvasTextEditor {
  // The text shape's key (the edit reports it).
  key as String

  // The text to start from.
  value as String

  // The field's left edge (scene units).
  x as Num

  // The field's top edge.
  y as Num

  // The field's width.
  width as Num

  // The field's height.
  height as Num

  // Enter breaks a line (Escape or a click elsewhere ends the edit).
  multiline as Bool or Null

  // The text's font family (CSS).
  fontFamily as String or Null

  // The text's size.
  fontSize as Num or Null

  // The text's line height.
  lineHeight as Num or Null

  // The text's colour.
  color as Color or Null
}

// The modifier keys held.
class VectorCanvasModifiers {
  // Shift is held.
  shift as Bool

  // Alt (Option) is held.
  alt as Bool

  // Control is held.
  ctrl as Bool

  // Command (or the Windows key) is held.
  meta as Bool
}

// Which curve handle of a path point: the point's index and 1 (in) or 2
// (out).
class VectorCanvasHandleRef {
  // The path point's index.
  index as Num

  // 1: the handle the curve arrives along; 2: the one it leaves along.
  which as Int
}

// One colour of a gradient.
class VectorCanvasColorStop {
  // Where the colour sits along the gradient, 0 to 1.
  offset as Num

  // The colour.
  color as Color
}
