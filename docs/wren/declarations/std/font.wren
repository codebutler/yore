// import "std/font" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A font as one immutable value: face, size in pixels, and three styles.
class Font {
  // A Font in face name at size pixels, with the styles given (none by
  // default).
  construct new(name as String, size as Num)

  // A Font in face name at size pixels, with the styles given (none by
  // default).
  construct new(name as String, size as Num, bold as Bool)

  // A Font in face name at size pixels, with the styles given (none by
  // default).
  construct new(name as String, size as Num, bold as Bool, italic as Bool)

  // A Font in face name at size pixels, with the styles given (none by
  // default).
  construct new(name as String, size as Num, bold as Bool, italic as Bool, underline as Bool)

  // The desktop's default font: the window's face at 14 pixels.
  static default() as Font

  // The font a `toString()` text names ("serif 18px bold"; "default" is the
  // default face), or null when the text is not one.
  static parse(text as String) as Font or Null

  // The face: "" for the default, or one of the desktop's faces.
  name as String

  // The size in pixels, 6 to 96.
  size as Num

  // true when the text is bold.
  bold as Bool

  // true when the text is italic.
  italic as Bool

  // true when the text is underlined.
  underline as Bool

  // The face, the size and the styles that are on ("serif 18px bold").
  toString as String // read-only

  // A copy in face name.
  withName(name as String) as Font

  // A copy at size pixels.
  withSize(size as Num) as Font

  // A copy, bold or not.
  withBold(bold as Bool) as Font

  // A copy, italic or not.
  withItalic(italic as Bool) as Font

  // A copy, underlined or not.
  withUnderline(underline as Bool) as Font

  // Whether other has the same face, size and styles (what `==` asks).
  equals(other as Font) as Bool
}
