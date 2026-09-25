import { expect, test } from "bun:test";
import { COLOR_TOKENS, Color, normalizeHex } from "./color.ts";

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
  for (const token of COLOR_TOKENS) expect(Color.theme(token).toString()).toBe(token);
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
    expect(Color.parse(color.toString())!.equals(color)).toBe(true);
  expect(Color.parse(" window ")!.token).toBe("window");
  expect(Color.parse("#fff/#000")!.hexIn("dark")).toBe("#000000");
  expect(Color.parse("nope")).toBeNull();
  expect(Color.parse("#fff/nope")).toBeNull();
  expect(Color.parse("")).toBeNull();
});
