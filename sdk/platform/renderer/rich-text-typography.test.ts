import { expect, test } from "bun:test";
import {
  resolveRichElementTypography,
  type RichTypography,
  type RichTypographyEnvironment,
} from "./rich-text-typography.ts";
import { parseRichFontFamilies } from "./rich-text-families.ts";
const parent: RichTypography = {
  families: parseRichFontFamilies('"Times New Roman",Times,serif'),
  size: 14,
  lineHeight: 1.5,
  weight: 400,
  style: "normal",
};
const host: RichTypographyEnvironment = {
  initialFamilies: parseRichFontFamilies("Times"),
  monoFamilies: parseRichFontFamilies('"Monaspace Krypton",monospace'),
  metrics: () => ({
    rootSize: 16,
    absoluteSizes: {
      "xx-small": 9,
      "x-small": 10,
      small: 13,
      medium: 16,
      large: 18,
      "x-large": 24,
      "xx-large": 32,
      "xxx-large": 48,
    },
  }),
};
const resolve = (tagName: string, attributes: Record<string, string> = {}, inherited = parent) =>
  resolveRichElementTypography(
    inherited,
    { namespace: "http://www.w3.org/1999/xhtml", tagName, attributes },
    host,
  );

test("rich typography combines profile fonts with inherited semantic elements", () => {
  expect(resolve("H1")).toMatchObject({ size: 25.2, weight: 700 });
  expect(resolve("BLOCKQUOTE").style).toBe("italic");
  expect(resolve("PRE")).toMatchObject({ size: 13, families: host.monoFamilies });
  expect(resolve("CODE").families).toEqual(parseRichFontFamilies("monospace"));
  expect(resolve("B", {}, resolve("B")).weight).toBe(900);
  const outer = resolve("SPAN", { style: "font:20px/150% Arial" });
  expect(resolve("SMALL", {}, outer)).toMatchObject({
    size: 20 / 1.2,
    lineHeight: { unit: "px", value: 30 },
    families: parseRichFontFamilies("Arial"),
  });
});

test("rich typography separates inherited, profile, initial and reverted font values", () => {
  expect(resolve("H1", { style: "font-size:inherit" }).size).toBe(14);
  expect(resolve("H1", { style: "font-size:initial" }).size).toBe(16);
  expect(resolve("H1", { style: "font-size:revert" }).size).toBe(28);
  expect(resolve("H1", { style: "font-size:revert-layer" }).size).toBe(25.2);
  expect(resolve("BLOCKQUOTE", { style: "font-style:revert" }).style).toBe("normal");
  expect(resolve("BLOCKQUOTE", { style: "font-style:revert-layer" }).style).toBe("italic");
  expect(resolve("PRE", { style: "font-family:revert" }).families).toEqual(
    parseRichFontFamilies("monospace"),
  );
  expect(resolve("FONT", { face: "Arial", size: "+1" })).toMatchObject({
    size: 18,
    families: parseRichFontFamilies("Arial"),
  });
  expect(resolve("FONT", { face: "Arial", size: "7", style: "all:revert" })).toEqual(parent);
  expect(() => resolve("SPAN", { style: "font-weight:var(--weight)" })).toThrow("Unresolved");
});
