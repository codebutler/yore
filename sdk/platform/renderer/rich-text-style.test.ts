import { expect, test } from "bun:test";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";

test("style parsing respects quoted separators, comments, escapes and property case", () => {
  const declarations = parseRichStyle(
    'font-family:"A;B:C";/* ; ignored */FONT-WEIGHT:700;f\\6f nt-style:italic',
  );
  expect(declarations.map(({ property, value, validity }) => [property, value, validity])).toEqual([
    ["font-family", '"A;B:C"', "valid"],
    ["font-weight", "700", "valid"],
    ["font-style", "italic", "valid"],
  ]);
});
test("invalid values and malformed declarations cannot erase valid earlier formatting", () => {
  const declarations = parseRichStyle(
    "font-weight:700; broken; font-weight:nope; font-style:italic !bogus; font-weight:400px",
  );
  const result = richSpecifiedValue(declarations, "font-weight");
  expect(result.kind).toBe("value");
  if (result.kind !== "absent") expect(result.declaration.value).toBe("700");
  expect(richSpecifiedValue(declarations, "font-style")).toEqual({ kind: "absent" });
});
test("important priority precedes source order, including duplicate declarations", () => {
  const declarations = parseRichStyle(
    "font-weight:400!important;font-weight:700;font-weight:500 !IMPORTANT;font-weight:900",
  );
  const result = richSpecifiedValue(declarations, "font-weight");
  expect(result.kind).toBe("value");
  if (result.kind !== "absent")
    expect(result.declaration).toEqual({
      property: "font-weight",
      value: "500",
      important: true,
      validity: "valid",
    });
});
test("custom properties preserve case and contextual values stay explicitly unresolved", () => {
  const declarations = parseRichStyle(
    "--Weight:700;--weight:400;font-weight:var(--Weight);color:env(custom-color)",
  );
  expect(declarations.map((d) => d.property)).toEqual([
    "--Weight",
    "--weight",
    "font-weight",
    "color",
  ]);
  expect(richSpecifiedValue(declarations, "font-weight").kind).toBe("unresolved");
  expect(richSpecifiedValue(declarations, "color").kind).toBe("unresolved");
  expect(Object.isFrozen(declarations[0])).toBe(true);
});
test("an unexpanded shorthand resets a longhand instead of exposing its stale value", () => {
  expect(
    richSpecifiedValue(parseRichStyle("font-weight:700;font:italic 16px serif"), "font-weight", [
      "font",
    ]),
  ).toMatchObject({ kind: "unresolved", reason: "shorthand" });
  expect(
    richSpecifiedValue(parseRichStyle("font:italic 16px serif;font-weight:700"), "font-weight", [
      "font",
    ]),
  ).toMatchObject({ kind: "value", declaration: { value: "700" } });
  expect(
    richSpecifiedValue(
      parseRichStyle("font-weight:700!important;font:italic 16px serif"),
      "font-weight",
      ["font"],
    ),
  ).toMatchObject({ kind: "value", declaration: { value: "700" } });
});

test("escaped keywords validate by decoded meaning and invalid angles do not reset italics", () => {
  expect(richSpecifiedValue(parseRichStyle("font-weight:b\\6fld"), "font-weight")).toMatchObject({
    kind: "value",
    declaration: { value: "bold" },
  });
  expect(
    richSpecifiedValue(parseRichStyle("font-style:italic;font-style:oblique 91deg"), "font-style"),
  ).toMatchObject({ kind: "value", declaration: { value: "italic" } });
  expect(parseRichStyle("font-style:oblique calc(180deg / 2)")[0].validity).toBe("deferred");
});
test("all resets normal properties but not custom properties or bidi direction", () => {
  const declarations = parseRichStyle("font-weight:700;direction:rtl;--Weight:700;all:initial");
  expect(richSpecifiedValue(declarations, "font-weight")).toMatchObject({
    kind: "unresolved",
    reason: "shorthand",
    declaration: { property: "all" },
  });
  expect(richSpecifiedValue(declarations, "direction")).toMatchObject({
    kind: "value",
    declaration: { value: "rtl" },
  });
  expect(richSpecifiedValue(declarations, "--Weight")).toMatchObject({
    kind: "unresolved",
    reason: "context",
    declaration: { property: "--Weight" },
  });
});
