// import "gui/printer" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record PrinterOptions {
  orientation as "portrait" or "landscape" or Null
  margin as "normal" or "narrow" or "none" or Null
}

// Prints documents built in code, line by line and page by page, from the
// program's window.
class Printer {
  // Prints `doc` from the program's window, on that window's page setup
  // unless `options` says otherwise. A document with nothing on it prints
  // nothing.
  static print(doc as PrintDocument)

  // Prints `doc` from the program's window, on that window's page setup
  // unless `options` says otherwise. A document with nothing on it prints
  // nothing.
  static print(doc as PrintDocument, options as PrinterOptions)
}

// A document to print, built in code with no printing in between: lines on
// pages, each line in the Font set when it was added.
class PrintDocument {
  // An empty document: one page, the default 14-pixel Font.
  construct new()

  // The document, as text: how many pages it has.
  toString as String // read-only

  // Sets the Font the next lines are added in.
  font as Font

  // Sets the Font the next lines are added in.
  font=(value as Font)

  // How many pages the document has so far.
  pageCount as Int // read-only

  // Sets the Font the next lines are added in.
  font(value as Font) as PrintDocument

  // The Font the next lines are added in.
  getFont() as Font

  // Adds one line: any value, as text. A "\n" inside starts another line;
  // `line()` adds a blank one.
  line() as PrintDocument

  // Adds one line: any value, as text. A "\n" inside starts another line;
  // `line()` adds a blank one.
  line(text as Printable) as PrintDocument

  // Starts the next page.
  pageBreak() as PrintDocument

  // The document so far: each page's lines.
  pages() as List(of List(of PrintLine))
}

// One line of a PrintDocument: its text and the Font it prints in.
class PrintLine {
  // The line's text.
  text as String

  // The Font it prints in.
  font as Font
}
