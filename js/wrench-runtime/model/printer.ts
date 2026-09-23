// Printer and PrintDocument — a Wrench program's printing, as binding
// descriptors. Pure.
//
// A PrintDocument is built in the VM with no host calls (its constructor and
// methods are VM members): lines, each with the Font set when it was added,
// on pages. `Printer.print(doc)` sends it as one checked value — its
// internal `pages_` field — and runtime.ts prints it from a running form's
// window.

import { ctor, defineService, defineValue, method, prop } from "../../wren/bindings/define.ts";
import { t, type ArgsOf, type HostOf } from "../../wren/bindings/types.ts";
import { Font } from "../../wren/stdlib/font.ts";

export const PrintDocument = defineValue("PrintDocument", {
  description:
    'A document to print, built in code with no printing in between: var doc = PrintDocument.new(), doc.font = Font.new("serif", 18), doc.line("Invoice"), doc.pageBreak(), then Printer.print(doc). Each line keeps the Font set when it was added.',
  fields: {
    pages_: t.list(t.list(t.record({ text: t.string, font: t.value(Font) }))),
  },
  constructors: {
    new: ctor({}, "An empty document: one page, the default 14-pixel Font.", {
      wren: `
        setMap_({"pages_": [[]]})
        _font = Font.new("", 14)
      `,
    }),
  },
  props: {
    font: prop(t.value(Font), "The Font the next lines are added in.", {
      wren: { get: "return _font", set: "_font = value" },
    }),
    pageCount: prop(t.int, "How many pages the document has so far.", {
      readOnly: true,
      wren: { get: 'return toMap_["pages_"].count' },
    }),
    toString: prop(t.string, "The document, as text: how many pages it has.", {
      readOnly: true,
      wren: { get: 'return "PrintDocument (%(pageCount) pages)"' },
    }),
  },
  methods: {
    line: method(
      { text: t.default(t.any, "") },
      t.void,
      'Adds one line (any value, as text; a "\\n" inside starts another line). line() adds a blank line.',
      {
        wren: `
          var font = _font.toMap_
          for (part in text.toString.split("\\n")) toMap_["pages_"][-1].add({"text": part, "font": font})
        `,
      },
    ),
    pageBreak: method({}, t.void, "Starts the next page.", { wren: 'toMap_["pages_"].add([])' }),
  },
});

/** Printer.print's options. */
const PRINT_OPTIONS = t.record({
  orientation: t.optional(t.enum(["portrait", "landscape"])),
  margin: t.optional(t.enum(["normal", "narrow", "none"])),
});

export const Printer = defineService("Printer", {
  description:
    "Prints a PrintDocument on the page Print Setup chose, unless the options say otherwise.",
  methods: {
    print: method(
      { doc: t.value(PrintDocument), options: t.optional(PRINT_OPTIONS) },
      t.void,
      "Prints doc; options may set orientation and margin. A document with nothing on it prints nothing.",
    ),
  },
});

/** A PrintDocument as the host receives it. */
export type PrintDocumentValue = ArgsOf<(typeof PrintDocument)["allFields"]>;
/** Printer.print's options as the host receives them. */
export type PrintOptionsValue = HostOf<typeof PRINT_OPTIONS>;

/** Wrench's own bindings (the prelude appends their Wren; runtime.ts and
 *  test-run.ts implement them). */
export const WRENCH_BINDINGS = [PrintDocument, Printer] as const;
