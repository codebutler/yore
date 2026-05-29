// @ts-nocheck
import { test, expect } from "bun:test";
import { parseRgbColor, resolveFontFamily } from "./skia.js";

// ── parseRgbColor ─────────────────────────────────────────────────────

test("parseRgbColor: rgb(space-separated)", () => {
  const c = parseRgbColor("rgb(40 70 140)");
  expect(c[0]).toBeCloseTo(40 / 255);
  expect(c[1]).toBeCloseTo(70 / 255);
  expect(c[2]).toBeCloseTo(140 / 255);
  expect(c[3]).toBe(1);
});

test("parseRgbColor: rgb(space-separated with slash-alpha)", () => {
  const c = parseRgbColor("rgb(40 70 140 / 0.5)");
  expect(c[0]).toBeCloseTo(40 / 255);
  expect(c[3]).toBe(0.5);
});

test("parseRgbColor: rgba(comma-legacy)", () => {
  const c = parseRgbColor("rgba(40, 70, 140, 0.5)");
  expect(c[0]).toBeCloseTo(40 / 255);
  expect(c[1]).toBeCloseTo(70 / 255);
  expect(c[2]).toBeCloseTo(140 / 255);
  expect(c[3]).toBe(0.5);
});

test("parseRgbColor: rgb(comma-legacy, no alpha)", () => {
  const c = parseRgbColor("rgb(40, 70, 140)");
  expect(c[3]).toBe(1);
});

test("parseRgbColor: 6-digit hex", () => {
  const c = parseRgbColor("#f2f6fa");
  expect(c[0]).toBeCloseTo(0xf2 / 255);
  expect(c[1]).toBeCloseTo(0xf6 / 255);
  expect(c[2]).toBeCloseTo(0xfa / 255);
  expect(c[3]).toBe(1);
});

test("parseRgbColor: 8-digit hex with alpha", () => {
  const c = parseRgbColor("#f2f6fa80");
  expect(c[3]).toBeCloseTo(0x80 / 255);
});

test("parseRgbColor: 3-digit hex", () => {
  const c = parseRgbColor("#fff");
  expect(c).toEqual([1, 1, 1, 1]);
});

test("parseRgbColor: transparent keyword", () => {
  expect(parseRgbColor("transparent")).toEqual([0, 0, 0, 0]);
});

test("parseRgbColor: whitespace tolerance", () => {
  const c = parseRgbColor("  rgb(40 70 140)  ");
  expect(c[0]).toBeCloseTo(40 / 255);
});

test("parseRgbColor: invalid input → null", () => {
  expect(parseRgbColor(null)).toBeNull();
  expect(parseRgbColor(undefined)).toBeNull();
  expect(parseRgbColor("bogus")).toBeNull();
  expect(parseRgbColor("#zz")).toBeNull();
  expect(parseRgbColor("rgb(40)")).toBeNull();
  expect(parseRgbColor("hsl(0, 50%, 50%)")).toBeNull(); // hsl not implemented yet
});

// ── resolveFontFamily ─────────────────────────────────────────────────

test("resolveFontFamily: single unquoted family", () => {
  expect(resolveFontFamily("VT323")).toBe("VT323");
});

test("resolveFontFamily: first quoted family", () => {
  expect(resolveFontFamily('"Bitcount Single Ink"')).toBe("Bitcount Single Ink");
  expect(resolveFontFamily("'Bitcount Single Ink'")).toBe("Bitcount Single Ink");
});

test("resolveFontFamily: stack — picks first concrete family", () => {
  expect(resolveFontFamily('"Bitcount Single Ink", "VT323", monospace')).toBe(
    "Bitcount Single Ink",
  );
  expect(resolveFontFamily("VT323, monospace")).toBe("VT323");
});

test("resolveFontFamily: skips generic keywords", () => {
  expect(resolveFontFamily("monospace")).toBeNull();
  expect(resolveFontFamily("sans-serif, system-ui")).toBeNull();
});

test("resolveFontFamily: generic order-insensitive", () => {
  // A stack that's just generics is still null.
  expect(resolveFontFamily("ui-monospace, monospace")).toBeNull();
});

test("resolveFontFamily: invalid input → null", () => {
  expect(resolveFontFamily(null)).toBeNull();
  expect(resolveFontFamily(undefined)).toBeNull();
  expect(resolveFontFamily("")).toBeNull();
  expect(resolveFontFamily(",,,")).toBeNull();
});
