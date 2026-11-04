// import "system/terminal" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The terminal a command-line program runs in: the arguments it was opened
// with, a line of input at a time, and output. A Wrench project whose App
// Type is Terminal (Project Properties ▸ App) has one; any other program has
// none, and every member aborts with `NO_TERMINAL`.
class Terminal {
  // The arguments after the program's name on the command line that opened it
  // (none when it was opened from the desktop).
  static args() as List(of String)

  // Waits for the next line typed into the terminal and returns it without
  // its line break; null at the end of the input.
  static readLine() as String or Null

  // Writes a value's text to the terminal, without a line break
  // (`System.print` adds one).
  static write(text as Printable)
}
