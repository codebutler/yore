import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "./project-model.ts";
import {
  formAsText,
  printerEndDoc,
  printerGet,
  printerInit,
  printerKillDoc,
  printerNewPage,
  printerPending,
  printerPrint,
  printerSet,
  printsSomething,
} from "./print-model.ts";

const hello = parseProject(
  readFileSync(new URL("../apps/wrench/samples/hello.wrench", import.meta.url), "utf8"),
).forms[0]!.doc;

test("formAsText lists the form, then each control's geometry and changed props", () => {
  const text = formAsText(hello);
  expect(text.startsWith('Form Form1\n  caption     = "Hello"\n  width       = 320\n')).toBe(true);
  expect(text).toContain("  Label Greeting\n    left     = 20\n");
  expect(text).toContain('    caption  = "What\'s your name?"\n  End');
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

test("Printer lines keep the font they were printed in, on the page they were printed on", () => {
  let p = printerInit({ orientation: "landscape", margin: "narrow" });
  expect(printerGet(p, "page")).toBe(1);
  expect(printerPending(p)).toBe(false);
  p = printerPrint(p, "Title");
  p = printerSet(p, "fontBold", true);
  p = printerSet(p, "fontSize", 20);
  p = printerPrint(p, "big\nand bold");
  p = printerNewPage(p);
  expect(printerGet(p, "page")).toBe(2);
  p = printerSet(p, "fontName", "code");
  p = printerPrint(p, "page two");
  const { doc, next } = printerEndDoc(p);
  expect(doc?.orientation).toBe("landscape");
  expect(doc?.margin).toBe("narrow");
  expect(doc?.pages.map((page) => page.map((line) => line.text))).toEqual([
    ["Title", "big", "and bold"],
    ["page two"],
  ]);
  expect(doc?.pages[0]![0]!.font.fontBold).toBe(false);
  expect(doc?.pages[0]![1]!.font).toMatchObject({ fontBold: true, fontSize: 20 });
  expect(doc?.pages[1]![0]!.font.fontName).toBe("code");
  // A new document keeps the font and the setup, not the pages.
  expect(printerGet(next, "page")).toBe(1);
  expect(printerGet(next, "fontName")).toBe("code");
  expect(printerGet(next, "orientation")).toBe("landscape");
});

test("endDoc sends nothing for an empty document and drops a trailing blank page", () => {
  expect(printerEndDoc(printerInit()).doc).toBeNull();
  const p = printerNewPage(printerPrint(printerInit(), "only"));
  expect(printerEndDoc(p).doc?.pages.length).toBe(1);
  // A deliberate blank page in the middle stays.
  const q = printerPrint(printerNewPage(printerNewPage(printerPrint(printerInit(), "a"))), "c");
  expect(printerEndDoc(q).doc?.pages.map((page) => page.length)).toEqual([1, 0, 1]);
});

test("killDoc throws the pages away and keeps the settings", () => {
  const p = printerKillDoc(printerSet(printerPrint(printerInit(), "x"), "fontItalic", true));
  expect(printerPending(p)).toBe(false);
  expect(printerGet(p, "fontItalic")).toBe(true);
});

test("bad Printer values are the program's errors", () => {
  const p = printerInit();
  expect(() => printerSet(p, "fontSize", "12")).toThrow("Printer.fontSize must be a number");
  expect(() => printerSet(p, "fontSize", 0)).toThrow("above 0");
  expect(() => printerSet(p, "fontBold", 1)).toThrow("true or false");
  expect(() => printerSet(p, "fontName", "Arial")).toThrow("Printer.fontName must be one of");
  expect(() => printerSet(p, "orientation", "sideways")).toThrow('"portrait" or "landscape"');
  expect(() => printerSet(p, "page", 3)).toThrow("newPage()");
  expect(() => printerGet(p, "copies")).toThrow("Printer has no property copies");
});
