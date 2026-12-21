// import "std/insets" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Space on four sides, in pixels: top, right, bottom and left.
class Insets {
  // Insets of top, right, bottom and left pixels (each rounded, at least 0).
  construct new(top as Num, right as Num, bottom as Num, left as Num)

  // The same space on every side.
  static all(value as Num) as Insets

  // Vertical space above and below, horizontal space left and right.
  static symmetric(vertical as Num, horizontal as Num) as Insets

  // The insets a CSS-style text names (one to four numbers, top first and
  // clockwise), or null when the text is not one.
  static parse(text as String) as Insets or Null

  // The space above, in pixels.
  top as Num

  // The space on the right, in pixels.
  right as Num

  // The space below, in pixels.
  bottom as Num

  // The space on the left, in pixels.
  left as Num

  // The shortest CSS-style text for these sides ("12 14", "6").
  toString as String // read-only

  // A copy with top pixels above.
  withTop(top as Num) as Insets

  // A copy with right pixels on the right.
  withRight(right as Num) as Insets

  // A copy with bottom pixels below.
  withBottom(bottom as Num) as Insets

  // A copy with left pixels on the left.
  withLeft(left as Num) as Insets

  // Whether other has the same four sides (what `==` asks).
  equals(other as Insets) as Bool
}
