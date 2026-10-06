import { expect, test } from "bun:test";
import {
  parseRichFontFamilies,
  resolveRichFontFamilies,
  resolveRichFontStack,
} from "./rich-text-families.ts";
import { parseRichStyle } from "./rich-text-style.ts";

test("font family lists distinguish names, escapes, and generics", () => {
  expect(
    parseRichFontFamilies(String.raw`"serif", Times New Roman, s\65 rif, "A,B", "A\22 B"`),
  ).toEqual([
    { kind: "named", name: "serif" },
    { kind: "named", name: "Times New Roman" },
    { kind: "generic", name: "serif" },
    { kind: "named", name: "A,B" },
    { kind: "named", name: 'A"B' },
  ]);
  for (const value of ["", "Arial,", "serif Foo", "var(--font)", "inherit"])
    expect(() => parseRichFontFamilies(value)).toThrow();
});

test("font family cascade preserves inheritance, shorthand, priority, and origin defaults", () => {
  const parent = parseRichFontFamilies("Arial"),
    initial = parseRichFontFamilies("serif"),
    defaults = parseRichFontFamilies("monospace"),
    reverted = parseRichFontFamilies("sans-serif");
  const resolve = (value: string) =>
    resolveRichFontFamilies(parent, parseRichStyle(value), initial, defaults, reverted);
  expect(resolve("")).toEqual(defaults);
  expect(resolve("font-family:inherit")).toEqual(parent);
  expect(resolve("all:unset")).toEqual(parent);
  expect(resolve("font-family:initial")).toEqual(initial);
  expect(resolve("font-family:revert")).toEqual(reverted);
  expect(resolve("font-family:revert-layer")).toEqual(defaults);
  expect(resolve('font:italic 12pt "Times New Roman",serif')).toEqual(
    parseRichFontFamilies('"Times New Roman",serif'),
  );
  expect(resolve("font-family:Arial!important;font:14px serif")).toEqual(parent);
  expect(resolve("font-family:Arial;font-family:???")).toEqual(parent);
  expect(() => resolve("font-family:var(--family)")).toThrow("Unresolved");
});

test("resolved stacks preserve fallback order and report absent names", () => {
  const queried: string[] = [];
  const result = resolveRichFontStack(parseRichFontFamilies('Missing,"serif",serif,Arial'), {
    named(name) {
      queried.push(name);
      return name === "Arial" ? ["sans"] : null;
    },
    generic(name) {
      expect(name).toBe("serif");
      return ["times", "symbols"];
    },
    fallback: ["sans", "symbols"],
  });
  expect(queried).toEqual(["Missing", "serif", "Arial"]);
  expect(result).toEqual({ aliases: ["times", "symbols", "sans"], missing: ["Missing", "serif"] });
  expect(Object.isFrozen(result.aliases)).toBe(true);
  expect(() =>
    resolveRichFontStack(parseRichFontFamilies("serif"), {
      named: () => null,
      generic: () => [],
      fallback: ["fallback"],
    }),
  ).toThrow("Unresolved");
});
