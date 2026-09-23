// Printer — a Wrench program's printing, as a binding descriptor. Pure.
//
// PrintDocument is built in Wren with no host calls (the class is hand
// Wren in the prelude — a value descriptor has no constructor or methods
// yet — over the bindings' `fromMap_` / `toMap_`); this declares its shape
// so `Printer.print(doc)` crosses as one checked value. Printer's host is
// runtime.ts (it prints from a running form's window).

import { defineService, defineValue, method } from "../../wren/bindings/define.ts";
import { t } from "../../wren/bindings/types.ts";
import { Font } from "../../wren/stdlib/font.ts";

export const PrintDocument = defineValue("PrintDocument", {
  description:
    "A document to print, built line by line; each line keeps the Font set when it was added.",
  fields: {
    pages: t.list(t.list(t.record({ text: t.string, font: t.value(Font) }))),
  },
});

export const Printer = defineService("Printer", {
  description:
    "Prints a PrintDocument on the page Print Setup chose, unless the options say otherwise.",
  methods: {
    print: method(
      {
        doc: t.value(PrintDocument),
        options: t.optional(
          t.record({
            orientation: t.optional(t.enum(["portrait", "landscape"])),
            margin: t.optional(t.enum(["normal", "narrow", "none"])),
          }),
        ),
      },
      t.void,
      "Prints doc; options may set orientation and margin. A document with nothing on it prints nothing.",
    ),
  },
});

/** Wrench's own bindings (the prelude appends their Wren; runtime.ts and
 *  test-run.ts implement them). */
export const WRENCH_BINDINGS = [Printer] as const;
