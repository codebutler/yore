// import "net/chat/message" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The composer's text style. Every field is optional; an unstyled line has
// none.
class MessageStyle {
  // Bold text.
  bold as Bool or Null

  // Italic text.
  italic as Bool or Null

  // Underlined text.
  underline as Bool or Null

  // The colour as `#rrggbb`, what builds from before the `Color` value read.
  // On the wire it is always a plain hex; from a stored line or an older
  // current build it may be any `Color` text (`accent`, `#336699/#88aadd`).
  // Never raw CSS.
  color as String or Null

  // The colour's `Color` text when it is a theme token or a light/dark pair
  // (`accent`, `#336699/#88aadd`), which a current reader prefers over
  // `color` so it paints in the reader's theme. Absent for a fixed hex.
  themeColor as String or Null
}
