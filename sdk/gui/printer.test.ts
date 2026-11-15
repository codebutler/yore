// Printer.print lays a PrintDocument out as pages and prints them from the
// caller's window; a PrintDocument is lines on pages, each in its Font.

import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Font } from "../std/font.ts";
import { print, PrintDocument } from "./printer.ts";
import { Window } from "./internal/widgets/window.ts";
import type { PrintOptions } from "../platform/renderer/types.ts";
import { RecordingRenderer, type WidgetNode } from "./widget-kernel.ts";
import { Text } from "./internal/widgets/text.ts";

/** A window that keeps what it was asked to print. */
class PrintingWindow extends Window {
  readonly prints: { content: WidgetNode; options: PrintOptions }[] = [];
  override printContent(content: WidgetNode, options: PrintOptions = {}): this {
    this.prints.push({ content, options });
    return this;
  }
}

/** The printed pages' line texts. */
function texts(content: WidgetNode): string[][] {
  return content.childNodes.map((page) =>
    page.childNodes.map((line) => (line as unknown as { getText(): string }).getText()),
  );
}

test("a document is lines on pages, each in the Font set when it was added", () => {
  const doc = new PrintDocument()
    .font(new Font("", 20, true))
    .line("Invoice")
    .font(new Font("code", 14))
    .line("a\nb")
    .pageBreak()
    .line();
  expect(doc.pageCount).toBe(2);
  expect(doc.toString()).toBe("PrintDocument (2 pages)");
  const pages = doc.pages();
  expect(pages.map((page) => page.map((line) => line.text))).toEqual([["Invoice", "a", "b"], [""]]);
  expect(pages[0][0].font.bold).toBe(true);
  expect(pages[0][1].font.name).toBe("code");
  expect(doc.getFont().name).toBe("code");
});

test("print sends the pages to the window with the options; blank lines keep their height", () => {
  const window = new PrintingWindow();
  const doc = new PrintDocument().line("one").line().pageBreak().line("two");
  print(doc, { orientation: "landscape", window });
  expect(window.prints).toHaveLength(1);
  expect(window.prints[0].options).toEqual({ orientation: "landscape" });
  expect(texts(window.prints[0].content)).toEqual([["one", " "], ["two"]]);
});

test("an empty document prints nothing; a trailing blank page is not sent", () => {
  const window = new PrintingWindow();
  print(new PrintDocument(), { window });
  print(new PrintDocument().pageBreak(), { window });
  expect(window.prints).toHaveLength(0);
  print(new PrintDocument().line("only").pageBreak(), { window });
  expect(texts(window.prints[0].content)).toEqual([["only"]]);
  // A blank page in the middle is kept.
  print(new PrintDocument().line("a").pageBreak().pageBreak().line("c"), { window });
  expect(texts(window.prints[1].content)).toEqual([["a"], [], ["c"]]);
});

test("printing needs a window", () => {
  expect(() => {
    print(new PrintDocument().line("x"));
  }).toThrow("needs a window");
});

test("a window's page setup and title are what its prints start from", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "report" } })
    .title("Report")
    .pageSetup({ margin: "narrow", orientation: "portrait" });
  const sheet = new Text("Totals");
  window.child(sheet);
  widgetKernel(window).mount(renderer, "desktop");
  expect(window.getPageSetup()).toEqual({ margin: "narrow", orientation: "portrait" });
  // The print's own options win; what it leaves out is the window's.
  sheet.print({ orientation: "landscape" });
  const printed = renderer.commands.filter((c) => c.type === "print");
  expect(printed).toEqual([
    {
      type: "print",
      id: sheet.id,
      options: { title: "Report", margin: "narrow", orientation: "landscape" },
    },
  ]);
});
