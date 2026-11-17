// Printing a document composed in code: a PrintDocument collects lines (each
// in the Font set when it was added) on pages, and Printer.print lays them
// out as toolkit widgets and prints them from the caller's window
// (Window.printContent), on that window's page setup.

/**
 * Prints documents built in code, line by line and page by page, from the
 * program's window.
 *
 * @example
 * ```wren
 * import "gui/printer" for Printer, PrintDocument
 * import "std/font" for Font
 * var doc = PrintDocument.new()
 * doc.font = Font.new("serif", 18)
 * doc.line("Invoice")
 * doc.pageBreak()
 * doc.line("Page two")
 * System.print(doc) //> PrintDocument (2 pages)
 * ```
 *
 * @wren-service
 */

import { Font } from "../std/font.ts";
import { requiredItem } from "../std/array.ts";
import { Box } from "./internal/widgets/box.ts";
import { Text } from "./internal/widgets/text.ts";
import { foregroundColor } from "./internal/widgets/widget.ts";
import type { Window } from "./internal/widgets/window.ts";

/** One line of a PrintDocument: its text and the Font it prints in. */
export interface PrintLine {
  /** The line's text. */
  readonly text: string;
  /** The Font it prints in. */
  readonly font: Font;
}

/**
 * A document to print, built in code with no printing in between: lines on
 * pages, each line in the Font set when it was added.
 */
export class PrintDocument {
  readonly #pages: PrintLine[][] = [[]];
  #font = new Font("", 14);

  /** An empty document: one page, the default 14-pixel Font. */
  // The explicit documented constructor is part of the generated Wren factory surface.
  // oxlint-disable-next-line no-useless-constructor
  constructor() {}

  /**
   * Sets the Font the next lines are added in.
   *
   * @example
   * ```wren
   * import "gui/printer" for PrintDocument
   * import "std/font" for Font
   * var doc = PrintDocument.new()
   * doc.font = Font.new("code", 12)
   * System.print(doc.font.size) //> 12
   * ```
   */
  font(value: Font): this {
    this.#font = value;
    return this;
  }

  /** The Font the next lines are added in. */
  getFont(): Font {
    return this.#font;
  }

  /**
   * Adds one line: any value, as text. A "\n" inside starts another line;
   * `line()` adds a blank one.
   *
   * @example
   * ```wren
   * import "gui/printer" for PrintDocument
   * var doc = PrintDocument.new()
   * doc.line("Total: %(3 * 4)")
   * doc.line()
   * ```
   *
   * @wren-text text
   */
  line(text: string = ""): this {
    const page = requiredItem(this.#pages, this.#pages.length - 1);
    for (const part of text.split("\n")) page.push({ text: part, font: this.#font });
    return this;
  }

  /** Starts the next page. */
  pageBreak(): this {
    this.#pages.push([]);
    return this;
  }

  /**
   * The document so far: each page's lines.
   *
   * @example
   * ```wren
   * import "gui/printer" for PrintDocument
   * var doc = PrintDocument.new()
   * doc.line("one\ntwo")
   * System.print(doc.pages()[0].map {|line| line.text }.toList) //> [one, two]
   * ```
   */
  pages(): PrintLine[][] {
    return this.#pages.map((page) => page.slice());
  }

  /**
   * How many pages the document has so far.
   *
   * @wren-int
   */
  get pageCount(): number {
    return this.#pages.length;
  }

  /** The document, as text: how many pages it has. */
  toString(): string {
    return `PrintDocument (${String(this.pageCount)} pages)`;
  }
}

/** How a printed document is laid out, and the window it prints from. */
export interface PrinterOptions {
  orientation?: "portrait" | "landscape";
  margin?: "normal" | "narrow" | "none";
  window?: Window | null;
}

/** The pages `doc` prints: one block per page, one Label per line in its
 *  Font. An empty line keeps its height. A trailing page nothing was written
 *  on is not a blank sheet; a document with nothing on it is null. */
function printedPages(doc: PrintDocument): Box | null {
  const pages = doc.pages();
  while (pages.length > 1 && requiredItem(pages, pages.length - 1).length === 0) pages.pop();
  if (pages.every((page) => page.length === 0)) return null;
  return new Box().foreground(foregroundColor()).children(
    pages.map((lines, index) => {
      const page = new Box();
      if (index) page.pageBreakBefore();
      for (const line of lines)
        page.child(new Text(line.text === "" ? " " : line.text).preWrap().font(line.font));
      return page;
    }),
  );
}

/**
 * Prints `doc` from the program's window, on that window's page setup unless
 * `options` says otherwise. A document with nothing on it prints nothing.
 *
 * @example
 * ```wren
 * import "gui/printer" for Printer, PrintDocument
 * var doc = PrintDocument.new()
 * doc.line("Hello, paper")
 * if (false) Printer.print(doc, {"orientation": "landscape"})
 * ```
 */
export function print(doc: PrintDocument, options: PrinterOptions = {}): void {
  const { window, ...page } = options;
  if (!window) throw new Error("Printer.print needs a window to print from.");
  const pages = printedPages(doc);
  if (pages) window.printContent(pages, page);
}
