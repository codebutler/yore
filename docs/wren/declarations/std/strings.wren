// import "std/strings" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Unicode case conversion and glob pattern matching shared by Wren programs
// and TypeScript apps.
class Strings {
  // Converts `text` to uppercase using Unicode case mapping.
  static upcase(text as String) as String

  // Converts `text` to lowercase using Unicode case mapping.
  static downcase(text as String) as String

  // Whether `text` matches the Tcl-style glob `pattern`.
  static globMatch(text as String, pattern as String) as Bool
}
