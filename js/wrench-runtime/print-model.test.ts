import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "./project-model.ts";
import { formAsText, printerDocument, printerFontOf, printsSomething } from "./print-model.ts";

const hello = parseProject(
  readFileSync(new URL("../apps/wrench/samples/hello.wrench", import.meta.url), "utf8"),
).forms[0]!.doc;

test("formAsText lists the form, then each control's geometry and changed props", () => {
  const text = formAsText(hello);
  expect(text.startsWith('Form Form1\n  text        = "Hello"\n  width       = 320\n')).toBe(true);
  expect(text).toContain("  Label Greeting\n    left     = 20\n");
  expect(text).toContain('    text     = "What\'s your name?"\n  End');
  // Defaults are left out: a Label's alignment, a TextBox's multiline.
  expect(text).not.toContain("alignment");
  expect(text).not.toContain("multiline");
  expect(text).toContain("  Button HelloButton\n");
  expect(text.endsWith("End\n")).toBe(true);
});

test("Print… needs something ticked", () => {
  expect(printsSomething({ formImage: false, code: false, formAsText: false })).toBe(false);
  expect(printsSomething({ formImage: false, code: true, formAsText: false })).toBe(true);
});

const font = (name: string, size: number, bold = false) => ({
  name,
  size,
  bold,
  italic: false,
  underline: false,
});

test("Printer.print: a PrintDocument's pages, each line in its own font", () => {
  const doc = printerDocument(
    {
      pages: [
        [
          { text: "Title", font: font("", 14) },
          { text: "big", font: font("", 20, true) },
        ],
        [{ text: "page two", font: font("code", 14) }],
      ],
    },
    null,
    { orientation: "landscape", margin: "narrow" },
  )!;
  expect(doc.pages.map((page) => page.map((line) => line.text))).toEqual([
    ["Title", "big"],
    ["page two"],
  ]);
  expect(doc.pages[0]![1]!.font).toEqual({
    fontName: "",
    fontSize: 20,
    fontBold: true,
    fontItalic: false,
    fontUnderline: false,
  });
  // Print Setup's page unless the options say otherwise.
  expect([doc.orientation, doc.margin]).toEqual(["landscape", "narrow"]);
  const portrait = printerDocument(
    { pages: [[{ text: "x", font: font("", 14) }]] },
    {
      orientation: "portrait",
    },
  )!;
  expect(portrait.orientation).toBe("portrait");
});

test("an empty document prints nothing; a trailing blank page is not sent", () => {
  expect(printerDocument({ pages: [[]] }, null)).toBeNull();
  const doc = printerDocument({ pages: [[{ text: "only", font: font("", 14) }], []] }, null)!;
  expect(doc.pages).toHaveLength(1);
  // A blank page in the middle is kept.
  const gap = printerDocument(
    { pages: [[{ text: "a", font: font("", 14) }], [], [{ text: "c", font: font("", 14) }]] },
    null,
  )!;
  expect(gap.pages.map((page) => page.length)).toEqual([1, 0, 1]);
});

test("bad Printer values are the program's errors", () => {
  expect(() => printerDocument({}, null)).toThrow("Printer.print takes a PrintDocument");
  const one = { pages: [[{ text: "x", font: font("", 14) }]] };
  expect(() => printerDocument(one, { orientation: "sideways" })).toThrow(
    '"portrait" or "landscape"',
  );
  expect(() => printerDocument(one, { margin: "wide" })).toThrow('"normal", "narrow" or "none"');
  expect(() => printerFontOf(font("Arial", 12), "Label1.font")).toThrow(
    "Label1.font: the font must be one of",
  );
  expect(() => printerFontOf({ name: "", size: 0 }, "Label1.font")).toThrow("above 0");
});
