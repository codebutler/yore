// import "std/color" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A colour: a theme colour that follows the desktop, a fixed "#rrggbb", or a
// pair that differs in light and dark mode.
class Color {
  // The theme colour named token ("accent", "foreground", …); any other name
  // is an error.
  static theme(token as String) as Color

  // A fixed colour, the same in light and dark mode, from "#rrggbb" or
  // "#rgb".
  static hex(value as String) as Color

  // A fixed colour from red, green and blue, each 0 to 255.
  static rgb(red as Num, green as Num, blue as Num) as Color

  // A colour that is light in light mode and dark in dark mode (each
  // "#rrggbb").
  static adaptive(light as String, dark as String) as Color

  // The colour a text names, or null: a theme colour ("accent"), a hex
  // ("#336699") or an adaptive pair ("#336699/#88aadd"), optionally followed
  // by "@" and an opacity ("accent@0.12") — what toString writes.
  static parse(text as String) as Color or Null

  // The canonical lowercase "#rrggbb" for "#rgb", "#rrggbb" or either without
  // the hash, or null when the text is not a hex colour.
  static normalizeHex(input as String) as String or Null

  // The names of the theme colours, in the order pickers offer them.
  static tokens as List(of String) // read-only

  // The desktop's accent colour.
  static accent as Color // read-only

  // The desktop's text colour.
  static foreground as Color // read-only

  // The desktop's background colour.
  static background as Color // read-only

  // The desktop's window colour.
  static window as Color // read-only

  // The desktop's button face colour.
  static button as Color // read-only

  // The desktop's text-field colour.
  static input as Color // read-only

  // The desktop's colour for success.
  static success as Color // read-only

  // The desktop's colour for warnings.
  static warning as Color // read-only

  // The desktop's colour for errors and destructive actions.
  static danger as Color // read-only

  // The desktop's colour for shared things.
  static share as Color // read-only

  // No colour at all: black at opacity 0.
  static transparent as Color // read-only

  // Black, #000000.
  static black as Color // read-only

  // White, #ffffff.
  static white as Color // read-only

  // Gray, #808080.
  static gray as Color // read-only

  // Silver, #c0c0c0.
  static silver as Color // read-only

  // Red, #ff0000.
  static red as Color // read-only

  // Maroon, #800000.
  static maroon as Color // read-only

  // Yellow, #ffff00.
  static yellow as Color // read-only

  // Olive, #808000.
  static olive as Color // read-only

  // Green, #00ff00.
  static green as Color // read-only

  // Teal, #008080.
  static teal as Color // read-only

  // Cyan, #00ffff.
  static cyan as Color // read-only

  // Blue, #0000ff.
  static blue as Color // read-only

  // Navy, #000080.
  static navy as Color // read-only

  // Magenta, #ff00ff.
  static magenta as Color // read-only

  // Purple, #800080.
  static purple as Color // read-only

  // Orange, #ffa500.
  static orange as Color // read-only

  // The theme colour this colour follows ("accent", …), or "" for a fixed or
  // adaptive colour.
  token as String

  // The hex painted in light mode ("" for a theme colour).
  light as String

  // The hex painted in dark mode ("" for a theme colour; the same as light
  // for a fixed colour).
  dark as String

  // true when this colour follows a theme colour.
  isTheme as Bool

  // true when this colour has a different hex in dark mode.
  isAdaptive as Bool

  // How opaque the colour is, from 0 (invisible) to 1 (solid, the default).
  opacity as Num

  // The theme colour's name, the hex, or "light/dark" for an adaptive colour;
  // "@0.5" follows when it is not solid.
  toString as String // read-only

  // This colour at another opacity, from 0 (invisible) to 1 (solid). A theme
  // colour stays a theme colour: it still follows the accent and dark mode.
  withOpacity(opacity as Num) as Color

  // The hex this colour paints in mode ("light" or "dark"), or null for a
  // theme colour, which only the desktop can resolve.
  hexIn(mode as "light" or "dark") as String or Null

  // Whether other is the same theme colour, or has the same light and dark
  // hex, at the same opacity.
  equals(other as Color) as Bool
}
