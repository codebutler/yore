// import "std/number-format" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Number formatting shared by Wren programs and TypeScript apps. Wren's
// Num.toString has different precision from JavaScript's formatting methods.
class NumberFormat {
  // Round to significant decimal digits, then write the shortest decimal
  // form.
  static significant(value as Num, digits as Num) as String

  // Write a number in scientific notation with this many fractional digits.
  static exponential(value as Num, digits as Num) as String

  // A byte count as a size in decimal units: "512 B", "41 KB", "491 MB", "2.5
  // GB".
  static byteSize(bytes as Num) as String
}
