import { expect, test } from "bun:test";
import {
  DEFAULT_PROPERTY_FONT,
  describePropertyFont,
  describePropertyList,
  formatPropertyFont,
  parsePropertyFont,
} from "./property-font.ts";

const families = [
  { value: "ui", label: "VT323" },
  { value: "code", label: "Iosevka Term Slab" },
];

test("a font round-trips through its row value with a stable key order", () => {
  const font = { family: "code", size: 18, bold: true, italic: false, underline: true };
  const text = formatPropertyFont(font);
  expect(text).toBe('{"family":"code","size":18,"bold":true,"italic":false,"underline":true}');
  expect(parsePropertyFont(text)).toEqual(font);
});

test("blank or malformed values read as the default font", () => {
  expect(parsePropertyFont("")).toEqual(DEFAULT_PROPERTY_FONT);
  expect(parsePropertyFont("{nope")).toEqual(DEFAULT_PROPERTY_FONT);
  expect(parsePropertyFont(undefined)).toEqual(DEFAULT_PROPERTY_FONT);
  expect(parsePropertyFont('{"size":-3,"bold":"yes"}')).toEqual(DEFAULT_PROPERTY_FONT);
});

test("summaries name the family label, size and style", () => {
  expect(
    describePropertyFont(
      { family: "code", size: 12, bold: true, italic: true, underline: false },
      families,
    ),
  ).toBe("Iosevka Term Slab, 12px, Bold Italic");
  expect(describePropertyFont(DEFAULT_PROPERTY_FONT, families)).toBe("Default, 14px");
  expect(describePropertyList("")).toBe("(0 items)");
  expect(describePropertyList("one")).toBe("(1 item)");
  expect(describePropertyList("a\nb\nc")).toBe("(3 items)");
});
