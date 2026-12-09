// import "gui/drawing" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record Pixels {
  width as Num
  height as Num
  data as Bytes
}

// Colours blended along a line, around a centre or across a circle, or mixed
// in a halftone: a paint's shader (`paint.shader(…)`).
class Gradient {
  // Colours along the line from x0, y0 to x1, y1.
  static linear(x0 as Num, y0 as Num, x1 as Num, y1 as Num, colors as List(of Color)) as Gradient

  // Colours along the line from x0, y0 to x1, y1.
  static linear(x0 as Num, y0 as Num, x1 as Num, y1 as Num, colors as List(of Color), stops as List(of Num)) as Gradient

  // Colours along the line from x0, y0 to x1, y1.
  static linear(x0 as Num, y0 as Num, x1 as Num, y1 as Num, colors as List(of Color), stops as List(of Num), tile as "clamp" or "repeat" or "mirror" or "decal") as Gradient

  // Colours in rings out from cx, cy to radius.
  static radial(cx as Num, cy as Num, radius as Num, colors as List(of Color)) as Gradient

  // Colours in rings out from cx, cy to radius.
  static radial(cx as Num, cy as Num, radius as Num, colors as List(of Color), stops as List(of Num)) as Gradient

  // Colours in rings out from cx, cy to radius.
  static radial(cx as Num, cy as Num, radius as Num, colors as List(of Color), stops as List(of Num), tile as "clamp" or "repeat" or "mirror" or "decal") as Gradient

  // Colours swept around cx, cy, from the start angle to the end angle in
  // degrees (0 is to the right, a full turn unless given).
  static sweep(cx as Num, cy as Num, colors as List(of Color)) as Gradient

  // Colours swept around cx, cy, from the start angle to the end angle in
  // degrees (0 is to the right, a full turn unless given).
  static sweep(cx as Num, cy as Num, colors as List(of Color), stops as List(of Num)) as Gradient

  // Colours swept around cx, cy, from the start angle to the end angle in
  // degrees (0 is to the right, a full turn unless given).
  static sweep(cx as Num, cy as Num, colors as List(of Color), stops as List(of Num), start as Num) as Gradient

  // Colours swept around cx, cy, from the start angle to the end angle in
  // degrees (0 is to the right, a full turn unless given).
  static sweep(cx as Num, cy as Num, colors as List(of Color), stops as List(of Num), start as Num, end as Num) as Gradient

  // Colours between two circles: the one at x0, y0 of radius r0 and the one
  // at x1, y1 of radius r1.
  static conical(x0 as Num, y0 as Num, r0 as Num, x1 as Num, y1 as Num, r1 as Num, colors as List(of Color)) as Gradient

  // Colours between two circles: the one at x0, y0 of radius r0 and the one
  // at x1, y1 of radius r1.
  static conical(x0 as Num, y0 as Num, r0 as Num, x1 as Num, y1 as Num, r1 as Num, colors as List(of Color), stops as List(of Num)) as Gradient

  // Colours between two circles: the one at x0, y0 of radius r0 and the one
  // at x1, y1 of radius r1.
  static conical(x0 as Num, y0 as Num, r0 as Num, x1 as Num, y1 as Num, r1 as Num, colors as List(of Color), stops as List(of Num), tile as "clamp" or "repeat" or "mirror" or "decal") as Gradient

  // Two colours mixed in a 4×4 ordered-dither halftone: `color` on `density`
  // (0 to 1) of the pixels, `surface` (clear unless given) on the rest, one
  // cell per pixel.
  static halftone(color as Color, density as Num) as Gradient

  // Two colours mixed in a 4×4 ordered-dither halftone: `color` on `density`
  // (0 to 1) of the pixels, `surface` (clear unless given) on the rest, one
  // cell per pixel.
  static halftone(color as Color, density as Num, surface as Color) as Gradient
}

// What happens to a shape's outline before it is drawn: dashes (`Dash`) or
// rounded corners (`Corner`).
class PathEffect {
}

// Dashes along an outline: on, off, on, off… in pixels, starting phase pixels
// in.
class Dash is PathEffect {
  // Dashes of the lengths given, on and off in turn.
  construct new(intervals as List(of Num))

  // Dashes of the lengths given, on and off in turn.
  construct new(intervals as List(of Num), phase as Num)
}

// Every sharp corner of an outline rounded to radius pixels.
class Corner is PathEffect {
  // Corners rounded to radius pixels.
  construct new(radius as Num)
}

// A blur or a shadow a paint puts on what it draws (`Blur`, `Shadow`).
class Filter {
}

// A soft blur, sigma pixels wide — a glow as a paint's `maskFilter`, a blur
// of everything as its `imageFilter`.
class Blur is Filter {
  // A blur sigma pixels wide.
  construct new(sigma as Num)
}

// A drop shadow dx, dy away, blurred sigma pixels, in color — under the
// shape, or alone when only is true.
class Shadow is Filter {
  // A shadow offset by dx, dy.
  construct new(dx as Num, dy as Num, sigma as Num, color as Color)

  // A shadow offset by dx, dy.
  construct new(dx as Num, dy as Num, sigma as Num, color as Color, only as Bool)
}

// How a shape is drawn: its colour or shader and opacity, fill or stroke, the
// stroke's width, ends and corners, how it blends, and any path effect or
// filter.
class Paint {
  // A paint that fills in the theme's foreground colour, fully opaque.
  construct new()

  // This paint in another colour (a theme colour follows the desktop).
  color(color as Color) as Paint

  // This paint at an opacity from 0 (invisible) to 1 (solid).
  alpha(alpha as Num) as Paint

  // This paint filling shapes (the default).
  fill() as Paint

  // This paint stroking outlines, width pixels wide (1 unless given).
  stroke() as Paint

  // This paint stroking outlines, width pixels wide (1 unless given).
  stroke(width as Num) as Paint

  // This paint with open stroke ends drawn "butt" (flat, the default),
  // "round" or "square".
  cap(cap as "butt" or "round" or "square") as Paint

  // This paint with stroke corners drawn "miter" (sharp, the default),
  // "round" or "bevel".
  join(join as "miter" or "round" or "bevel") as Paint

  // This paint with sharp corners cut to a bevel once they are longer than
  // limit stroke widths (4 unless changed).
  miter(limit as Num) as Paint

  // This paint with smoothed edges (the default), or, given false, hard pixel
  // edges.
  antialias() as Paint

  // This paint with smoothed edges (the default), or, given false, hard pixel
  // edges.
  antialias(on as Bool) as Paint

  // This paint combining with what is already drawn by mode ("sourceOver",
  // the default, paints over it).
  blendMode(mode as "clear" or "source" or "destination" or "sourceOver" or "destinationOver" or "sourceIn" or "destinationIn" or "sourceOut" or "destinationOut" or "sourceAtop" or "destinationAtop" or "xor" or "plus" or "modulate" or "screen" or "overlay" or "darken" or "lighten" or "colorDodge" or "colorBurn" or "hardLight" or "softLight" or "difference" or "exclusion" or "multiply" or "hue" or "saturation" or "color" or "luminosity") as Paint

  // This paint drawing a gradient instead of its colour (its alpha still
  // applies), or, given null, its colour again.
  shader() as Paint

  // This paint drawing a gradient instead of its colour (its alpha still
  // applies), or, given null, its colour again.
  shader(gradient as Gradient) as Paint

  // This paint changing each outline it draws first (dashes, rounded
  // corners), or, given null, not.
  pathEffect() as Paint

  // This paint changing each outline it draws first (dashes, rounded
  // corners), or, given null, not.
  pathEffect(effect as PathEffect) as Paint

  // This paint blurring the edges of what it draws (a glow), or, given null,
  // not.
  maskFilter() as Paint

  // This paint blurring the edges of what it draws (a glow), or, given null,
  // not.
  maskFilter(filter as Blur) as Paint

  // This paint blurring or shadowing everything it draws, or, given null,
  // not.
  imageFilter() as Paint

  // This paint blurring or shadowing everything it draws, or, given null,
  // not.
  imageFilter(filter as Filter) as Paint

  // The colour this paint draws in.
  getColor() as Color

  // The opacity this paint draws at, 0 to 1.
  getAlpha() as Num

  // true when this paint strokes outlines instead of filling shapes.
  isStroke() as Bool

  // How wide this paint strokes, in pixels.
  getStrokeWidth() as Num

  // Whether other draws exactly as this paint does.
  equals(other as Paint) as Bool
}

// A rectangle: its left and top, its width and height, in pixels.
class Bounds {
  // The rectangle with its top-left at x, y.
  construct new(x as Num, y as Num, width as Num, height as Num)

  // The left edge, in pixels.
  x as Num

  // The top edge, in pixels.
  y as Num

  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num

  // This rectangle moved in by d pixels on every side (out, for a negative
  // d).
  inset(d as Num) as Bounds

  // Whether the point x, y is inside.
  contains(x as Num, y as Num) as Bool
}

// Each corner's radius, clockwise from the top-left.
class Corners {
  // Corners of these radii, clockwise from the top-left.
  construct new(topLeft as Num, topRight as Num, bottomRight as Num, bottomLeft as Num)

  // The top-left corner's radius.
  topLeft as Num

  // The top-right corner's radius.
  topRight as Num

  // The bottom-right corner's radius.
  bottomRight as Num

  // The bottom-left corner's radius.
  bottomLeft as Num
}

// A border drawn just inside a quad's edge: its width and colour.
class Border {
  // A border width pixels wide in color.
  construct new(width as Num, color as Color)

  // How wide the border is, in pixels.
  width as Num

  // The border's colour.
  color as Color
}

// An outline made of lines and curves, built up point by point, then drawn,
// filled or clipped to.
class Path {
  // Makes an empty path.
  construct new()

  // Starts a new piece of the outline at x, y.
  moveTo(x as Num, y as Num) as Path

  // A straight line to x, y.
  lineTo(x as Num, y as Num) as Path

  // A curve to x, y bent towards the control point x1, y1.
  quadTo(x1 as Num, y1 as Num, x as Num, y as Num) as Path

  // A curve to x, y bent by two control points.
  cubicTo(x1 as Num, y1 as Num, x2 as Num, y2 as Num, x as Num, y as Num) as Path

  // A conic curve to x, y bent towards x1, y1 by weight w (1 is a circular
  // arc's shape).
  conicTo(x1 as Num, y1 as Num, x as Num, y as Num, w as Num) as Path

  // A line then a circular arc of radius that turns the corner from the
  // current point via x1, y1 towards x2, y2.
  arcTo(x1 as Num, y1 as Num, x2 as Num, y2 as Num, radius as Num) as Path

  // An arc of the oval in the box x, y, width, height, from the start angle,
  // sweep degrees clockwise.
  arc(x as Num, y as Num, width as Num, height as Num, start as Num, sweep as Num) as Path

  // Closes the current piece with a line back to where it started.
  close() as Path

  // Adds a rectangle as a piece of its own.
  addRect(x as Num, y as Num, width as Num, height as Num) as Path

  // Adds a rounded rectangle (one radius, or each corner's).
  addRoundRect(x as Num, y as Num, width as Num, height as Num, radius as Num or Corners) as Path

  // Adds the oval that fills the box x, y, width, height.
  addOval(x as Num, y as Num, width as Num, height as Num) as Path

  // Adds a circle around x, y.
  addCircle(x as Num, y as Num, radius as Num) as Path

  // Which parts of a path that crosses itself are inside: "winding" (the
  // default) or "evenOdd" (alternate).
  fillRule(rule as "winding" or "evenOdd") as Path

  // Whether nothing has been added yet.
  isEmpty() as Bool

  // An unfrozen copy of this path to carry on building.
  copy() as Path

  // The outline of everything inside either path (frozen).
  union(other as Path) as Path

  // The outline of what is inside both paths (frozen).
  intersect(other as Path) as Path

  // The outline of what is inside this path but not other (frozen).
  difference(other as Path) as Path

  // The outline of what is inside exactly one of the paths (frozen).
  xor(other as Path) as Path
}

// A picture from an image file's bytes (PNG, JPEG, GIF or WebP), for
// `drawImage`.
class Bitmap {
  // The picture these image file bytes hold (an error for bytes that are not
  // a PNG, JPEG, GIF or WebP image).
  construct new(bytes as Bytes)

  // The picture's width, in pixels.
  width as Num // read-only

  // The picture's height, in pixels.
  height as Num // read-only
}

// What a Canvas's Paint event draws with: one frame of the canvas's picture.
class Painter {
  // The canvas's width, in pixels.
  width as Num

  // The canvas's height, in pixels.
  height as Num

  // Device pixels per pixel on the screen the canvas is on (2 on a HiDPI
  // screen).
  density as Num

  // Fills the whole canvas with color, or makes it transparent (the canvas's
  // background shows through) when given none.
  clear()

  // Fills the whole canvas with color, or makes it transparent (the canvas's
  // background shows through) when given none.
  clear(color as Color)

  // Fills everything inside the current clip with paint.
  drawPaint(paint as Paint)

  // Draws a rectangle with its top-left at x, y.
  drawRect(x as Num, y as Num, width as Num, height as Num, paint as Paint)

  // Draws a rounded rectangle (one radius, or each corner's).
  drawRoundRect(x as Num, y as Num, width as Num, height as Num, radius as Num or Corners, paint as Paint)

  // Draws the oval that fills the box x, y, width, height.
  drawOval(x as Num, y as Num, width as Num, height as Num, paint as Paint)

  // Draws an arc of the oval in the box x, y, width, height, from the start
  // angle, sweep degrees clockwise; with center, a pie slice.
  drawArc(x as Num, y as Num, width as Num, height as Num, start as Num, sweep as Num, center as Bool, paint as Paint)

  // Draws a circle around x, y.
  drawCircle(x as Num, y as Num, radius as Num, paint as Paint)

  // Draws a line from x0, y0 to x1, y1 (a filling paint draws it one pixel
  // wide).
  drawLine(x0 as Num, y0 as Num, x1 as Num, y1 as Num, paint as Paint)

  // Draws the points x0, y0, x1, y1, … as dots ("points"), as separate lines
  // between pairs ("lines"), or joined up ("polygon").
  drawPoints(mode as "points" or "lines" or "polygon", points as List(of Num), paint as Paint)

  // Draws a path's outline or its inside, as the paint says; the path
  // freezes.
  drawPath(path as Path, paint as Paint)

  // Draws a box with rounded corners filled with a colour or gradient, and a
  // border inside its edge — one call for most of what a user interface
  // draws.
  drawQuad(bounds as Bounds, radius as Num or Corners)

  // Draws a box with rounded corners filled with a colour or gradient, and a
  // border inside its edge — one call for most of what a user interface
  // draws.
  drawQuad(bounds as Bounds, radius as Num or Corners, fill as Color or Gradient)

  // Draws a box with rounded corners filled with a colour or gradient, and a
  // border inside its edge — one call for most of what a user interface
  // draws.
  drawQuad(bounds as Bounds, radius as Num or Corners, fill as Color or Gradient, border as Border)

  // Draws a picture with its top-left at x, y, at its own size; a paint gives
  // it an alpha, a blend mode or a filter, and with antialias off keeps
  // pixels square when scaled.
  drawImage(bitmap as Bitmap, x as Num, y as Num)

  // Draws a picture with its top-left at x, y, at its own size; a paint gives
  // it an alpha, a blend mode or a filter, and with antialias off keeps
  // pixels square when scaled.
  drawImage(bitmap as Bitmap, x as Num, y as Num, paint as Paint)

  // Draws a picture stretched to fill bounds.
  drawImageRect(bitmap as Bitmap, bounds as Bounds)

  // Draws a picture stretched to fill bounds.
  drawImageRect(bitmap as Bitmap, bounds as Bounds, paint as Paint)

  // Draws straight RGBA pixels (a camera frame, a framebuffer, pixels a
  // program computed) with their top-left at x, y, one pixel per unit; they
  // are copied, so the buffer may be refilled at once.
  drawPixels(pixels as Pixels, x as Num, y as Num)

  // Draws straight RGBA pixels (a camera frame, a framebuffer, pixels a
  // program computed) with their top-left at x, y, one pixel per unit; they
  // are copied, so the buffer may be refilled at once.
  drawPixels(pixels as Pixels, x as Num, y as Num, paint as Paint)

  // Draws straight RGBA pixels stretched to fill bounds; with antialias off
  // they stay square.
  drawPixelsRect(pixels as Pixels, bounds as Bounds)

  // Draws straight RGBA pixels stretched to fill bounds; with antialias off
  // they stay square.
  drawPixelsRect(pixels as Pixels, bounds as Bounds, paint as Paint)

  // Draws text with its baseline starting at x, y, in font (the desktop's UI
  // font unless given).
  drawText(text as String, x as Num, y as Num, paint as Paint)

  // Draws text with its baseline starting at x, y, in font (the desktop's UI
  // font unless given).
  drawText(text as String, x as Num, y as Num, paint as Paint, font as Font)

  // How wide text is in font (the desktop's UI font unless given), in pixels.
  measureText(text as String) as Num

  // How wide text is in font (the desktop's UI font unless given), in pixels.
  measureText(text as String, font as Font) as Num

  // How far font's letters rise above their baseline, in pixels (the
  // desktop's UI font unless given): text drawn at y + this has its top at y.
  textAscent() as Num

  // How far font's letters rise above their baseline, in pixels (the
  // desktop's UI font unless given): text drawn at y + this has its top at y.
  textAscent(font as Font) as Num

  // Remembers the current transform and clip, until the matching `restore`.
  save()

  // Like `save`, and draws everything until the matching `restore` on a layer
  // of its own, which is then put down through paint (its alpha, blend mode,
  // filter) — or plainly when given none.
  saveLayer()

  // Like `save`, and draws everything until the matching `restore` on a layer
  // of its own, which is then put down through paint (its alpha, blend mode,
  // filter) — or plainly when given none.
  saveLayer(paint as Paint)

  // Goes back to the transform and clip the matching `save` remembered.
  restore()

  // Moves everything drawn after this by dx, dy.
  translate(dx as Num, dy as Num)

  // Turns everything drawn after this by degrees, clockwise, around the
  // current origin.
  rotate(degrees as Num)

  // Scales everything drawn after this by sx across and sy down (sy is sx
  // unless given).
  scale(sx as Num)

  // Scales everything drawn after this by sx across and sy down (sy is sx
  // unless given).
  scale(sx as Num, sy as Num)

  // Slants everything drawn after this: x moves by sx × y, y by sy × x.
  skew(sx as Num, sy as Num)

  // Multiplies the transform by the matrix [a c e; b d f] (x' = a·x + c·y +
  // e, y' = b·x + d·y + f).
  concat(a as Num, b as Num, c as Num, d as Num, e as Num, f as Num)

  // Draws only inside the rectangle from now on (or, with outside, only
  // outside it), until the matching `restore`.
  clipRect(x as Num, y as Num, width as Num, height as Num)

  // Draws only inside the rectangle from now on (or, with outside, only
  // outside it), until the matching `restore`.
  clipRect(x as Num, y as Num, width as Num, height as Num, outside as Bool)

  // Draws only inside the rounded rectangle from now on, until the matching
  // `restore`.
  clipRoundRect(x as Num, y as Num, width as Num, height as Num, radius as Num or Corners)

  // Draws only inside the path from now on (or, with outside, only outside
  // it), until the matching `restore`; the path freezes.
  clipPath(path as Path)

  // Draws only inside the path from now on (or, with outside, only outside
  // it), until the matching `restore`; the path freezes.
  clipPath(path as Path, outside as Bool)

  // Draws everything until `endLayer` into the offscreen layer named name,
  // covering the rectangle x, y, width × height, instead of onto the canvas;
  // true when it carries on drawing into a layer of that name, rectangle and
  // scale, false when the layer starts empty.
  beginLayer(name as String, x as Num, y as Num, width as Num, height as Num) as Bool

  // Ends what `beginLayer` began: drawing goes onto the canvas again.
  endLayer()

  // Draws the layer named name where its picture would land if drawn now
  // moved by dx, dy (the move rounded to whole device pixels, its pixels
  // copied as they are); false when the canvas has no such layer — never
  // drawn, dropped, or let go when the canvas's size, density or theme
  // changed.
  drawLayer(name as String) as Bool

  // Draws the layer named name where its picture would land if drawn now
  // moved by dx, dy (the move rounded to whole device pixels, its pixels
  // copied as they are); false when the canvas has no such layer — never
  // drawn, dropped, or let go when the canvas's size, density or theme
  // changed.
  drawLayer(name as String, dx as Num) as Bool

  // Draws the layer named name where its picture would land if drawn now
  // moved by dx, dy (the move rounded to whole device pixels, its pixels
  // copied as they are); false when the canvas has no such layer — never
  // drawn, dropped, or let go when the canvas's size, density or theme
  // changed.
  drawLayer(name as String, dx as Num, dy as Num) as Bool

  // Draws the layer named name where its picture would land if drawn now
  // moved by dx, dy under the current scale (linearly resampled for
  // interactive previews such as zooming); false when the canvas has no such
  // layer.
  drawLayerScaled(name as String) as Bool

  // Draws the layer named name where its picture would land if drawn now
  // moved by dx, dy under the current scale (linearly resampled for
  // interactive previews such as zooming); false when the canvas has no such
  // layer.
  drawLayerScaled(name as String, dx as Num) as Bool

  // Draws the layer named name where its picture would land if drawn now
  // moved by dx, dy under the current scale (linearly resampled for
  // interactive previews such as zooming); false when the canvas has no such
  // layer.
  drawLayerScaled(name as String, dx as Num, dy as Num) as Bool

  // Lets the layer named name go (nothing happens when there is none).
  dropLayer(name as String)
}
