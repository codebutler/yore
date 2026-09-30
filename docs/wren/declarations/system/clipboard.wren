// import "system/clipboard" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Reads and replaces the text on the system clipboard, the one Copy and Paste
// use in every app.
class Clipboard {
  // The text this desktop last copied, whether or not the system clipboard
  // still holds it.
  static lastCopied() as String

  // The text on the system clipboard, or null when the browser will not give
  // it up.
  static read() as String or Null

  // Replaces the clipboard's contents with text exactly as given.
  static writeRaw(text as String)

  // Replaces the clipboard's contents with text.
  static write(text as String)

  // Replaces the clipboard's contents with a PNG image.
  static writeImage(png as Bytes)

  // A PNG image on the system clipboard, or null when there isn't one.
  static readImage() as Bytes or Null
}
