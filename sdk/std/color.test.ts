import { required as requiredFixtureValue } from "./testing/required.ts";
import { expect, test } from "bun:test";
import { Color, normalizeHex } from "./color.ts";

test("normalizeHex is the one door for a hex", () => {
  expect(normalizeHex("#ABCDEF")).toBe("#abcdef");
  expect(normalizeHex("abcdef")).toBe("#abcdef");
  expect(normalizeHex("  #F00 ")).toBe("#ff0000");
  expect(normalizeHex("#ff00")).toBeNull();
  expect(normalizeHex("rgb(1,2,3)")).toBeNull();
  expect(normalizeHex("")).toBeNull();
});

test("a theme colour keeps its token and has no hex of its own", () => {
  const accent = Color.accent;
  expect(accent.token).toBe("accent");
  expect(accent.isTheme).toBe(true);
  expect(accent.isAdaptive).toBe(false);
  expect(accent.hexIn("light")).toBeNull();
  expect(accent.hexIn("dark")).toBeNull();
  expect(accent.equals(Color.theme("accent"))).toBe(true);
  for (const token of Color.tokens) expect(Color.theme(token).toString()).toBe(token);
  expect(() => Color.theme("purple")).toThrow(/not a theme colour/);
});

test("a fixed colour is the same hex in both modes", () => {
  const blue = Color.hex("#369");
  expect(blue.toString()).toBe("#336699");
  expect(blue.hexIn("light")).toBe("#336699");
  expect(blue.hexIn("dark")).toBe("#336699");
  expect(blue.isAdaptive).toBe(false);
  expect(() => Color.hex("accent")).toThrow(/not a #rrggbb/);
});

test("an adaptive colour paints its own half per mode", () => {
  const pair = Color.adaptive("#336699", "#88AADD");
  expect(pair.isAdaptive).toBe(true);
  expect(pair.hexIn("light")).toBe("#336699");
  expect(pair.hexIn("dark")).toBe("#88aadd");
  expect(pair.toString()).toBe("#336699/#88aadd");
  // Equal halves are just a fixed colour.
  expect(Color.adaptive("#123456", "#123456").equals(Color.hex("#123456"))).toBe(true);
});

test("parse reads everything toString writes", () => {
  for (const color of [
    Color.accent,
    Color.danger,
    Color.hex("#abcdef"),
    Color.adaptive("#010203", "#fefdfc"),
  ])
    expect(
      requiredFixtureValue(
        Color.parse(color.toString()),
        "parse reads everything toString writes requires Color.parse(color.toString())",
      ).equals(color),
    ).toBe(true);
  expect(
    requiredFixtureValue(
      Color.parse(" window "),
      'parse reads everything toString writes requires Color.parse(" window ")',
    ).token,
  ).toBe("window");
  expect(
    requiredFixtureValue(
      Color.parse("#fff/#000"),
      'parse reads everything toString writes requires Color.parse("#fff/#000")',
    ).hexIn("dark"),
  ).toBe("#000000");
  expect(Color.parse("nope")).toBeNull();
  expect(Color.parse("#fff/nope")).toBeNull();
  expect(Color.parse("")).toBeNull();
});

test("opacity: solid colours keep their text; a translucent one round-trips with @", () => {
  expect(Color.accent.opacity).toBe(1);
  const forms = [
    Color.accent,
    Color.window,
    Color.hex("#336699"),
    Color.adaptive("#336699", "#88aadd"),
    Color.accent.withOpacity(0.12),
    Color.window.withOpacity(0.5),
    Color.hex("#336699").withOpacity(0.25),
    Color.adaptive("#336699", "#88aadd").withOpacity(0.4),
    Color.transparent,
  ];
  const texts = forms.map((c) => c.toString());
  expect(texts).toEqual([
    "accent",
    "window",
    "#336699",
    "#336699/#88aadd",
    "accent@0.12",
    "window@0.5",
    "#336699@0.25",
    "#336699/#88aadd@0.4",
    "#000000@0",
  ]);
  for (const color of forms)
    expect(
      requiredFixtureValue(
        Color.parse(color.toString()),
        "opacity: solid colours keep their text; a translucent one round-trips with @ requires Color.parse(color.toString())",
      ).equals(color),
    ).toBe(true);
  // withOpacity sets, it does not multiply; out-of-range clamps.
  expect(Color.accent.withOpacity(0.5).withOpacity(0.2).opacity).toBe(0.2);
  expect(Color.accent.withOpacity(3).opacity).toBe(1);
  expect(Color.accent.withOpacity(0.5).isTheme).toBe(true);
  expect(Color.accent.equals(Color.accent.withOpacity(0.5))).toBe(false);
  for (const bad of ["accent@", "accent@2", "accent@x", "@0.5", "#336699@-1"])
    expect(Color.parse(bad)).toBeNull();
});

test("foreign colour components retain numeric and text normalization", () => {
  const rgb: unknown = Reflect.apply(Color.rgb.bind(Color), undefined, ["1", "2", "3"]);
  const parsed: unknown = Reflect.apply(Color.parse.bind(Color), undefined, [123]);
  if (!(rgb instanceof Color) || !(parsed instanceof Color))
    throw new Error("Expected normalized colour values");
  expect(rgb.toString()).toBe("#010203");
  expect(parsed.toString()).toBe("#112233");
});
