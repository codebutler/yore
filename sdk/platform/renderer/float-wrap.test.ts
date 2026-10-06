import { describe, expect, test } from "bun:test";
import {
  clearedTop,
  floatInsets,
  wrapBands,
  wrapSegments,
  type PlacedFloat,
  type WrapLine,
} from "./float-wrap.ts";

// A fake line breaker: every character is 10px wide, every line 20px tall,
// breaking anywhere.
const fixedLines =
  (length: number) =>
  (width: number, from: number): WrapLine[] => {
    const perLine = Math.max(1, Math.floor(width / 10));
    const lines: WrapLine[] = [];
    for (let start = from; start < length; start += perLine)
      lines.push({ start, end: Math.min(length, start + perLine), height: 20 });
    return lines;
  };

const flag: PlacedFloat = { side: "right", top: 0, bottom: 150, width: 216 };

describe("clearedTop", () => {
  test("a box that clears starts below the floats of that side", () => {
    const left: PlacedFloat = { side: "left", top: 0, bottom: 300, width: 50 };
    expect(clearedTop(40, undefined, [flag, left])).toBe(40);
    expect(clearedTop(40, "right", [flag, left])).toBe(150);
    expect(clearedTop(40, "left", [flag, left])).toBe(300);
    expect(clearedTop(40, "both", [flag, left])).toBe(300);
    expect(clearedTop(400, "both", [flag, left])).toBe(400);
  });
});

describe("floatInsets", () => {
  test("a right float reaches in only as far as it overlaps the box", () => {
    // Container 700 wide; the float's margin box covers x 484..700.
    expect(floatInsets([flag], 0, 20, 0, 700, 700)).toEqual({ left: 0, right: 216 });
    // A 400px measure ends before the float: nothing to avoid.
    expect(floatInsets([flag], 0, 20, 0, 400, 700)).toEqual({ left: 0, right: 0 });
    // A 500px measure overlaps it by 16px.
    expect(floatInsets([flag], 0, 20, 0, 500, 700)).toEqual({ left: 0, right: 16 });
    // Below the float: nothing.
    expect(floatInsets([flag], 150, 170, 0, 700, 700)).toEqual({ left: 0, right: 0 });
  });

  test("a left float pushes the box's start", () => {
    const left: PlacedFloat = { side: "left", top: 10, bottom: 50, width: 120 };
    expect(floatInsets([left], 0, 20, 0, 700, 700)).toEqual({ left: 120, right: 0 });
    expect(floatInsets([left], 0, 20, 20, 680, 700)).toEqual({ left: 100, right: 0 });
  });
});

describe("wrapBands", () => {
  test("a paragraph that starts beside a float: narrowed, then full width", () => {
    expect(wrapBands([flag], 40, 0, 700, 700)).toEqual([
      { top: 0, bottom: 110, left: 0, right: 216 },
      { top: 110, bottom: Infinity, left: 0, right: 0 },
    ]);
  });

  test("no float in reach: no bands, the plain path", () => {
    expect(wrapBands([flag], 150, 0, 700, 700)).toEqual([]);
    expect(wrapBands([flag], 0, 0, 400, 700)).toEqual([]);
    expect(wrapBands([], 0, 0, 700, 700)).toEqual([]);
  });

  test("a float that starts partway down the box", () => {
    const later: PlacedFloat = { side: "right", top: 60, bottom: 100, width: 100 };
    expect(wrapBands([later], 20, 0, 700, 700)).toEqual([
      { top: 0, bottom: 40, left: 0, right: 0 },
      { top: 40, bottom: 80, left: 0, right: 100 },
      { top: 80, bottom: Infinity, left: 0, right: 0 },
    ]);
  });

  test("stacked floats of different widths give a band each", () => {
    const map: PlacedFloat = { side: "right", top: 150, bottom: 300, width: 316 };
    expect(wrapBands([flag, map], 0, 0, 700, 700)).toEqual([
      { top: 0, bottom: 150, left: 0, right: 216 },
      { top: 150, bottom: 300, left: 0, right: 316 },
      { top: 300, bottom: Infinity, left: 0, right: 0 },
    ]);
  });
});

describe("wrapSegments", () => {
  test("no bands: one segment of every line", () => {
    const segments = wrapSegments([], 100, 35, fixedLines(35));
    expect(segments).toEqual([{ start: 0, end: 35, top: 0, left: 0, width: 100, height: 80 }]);
  });

  test("lines beside the float are short; the lines below it run full width", () => {
    // 100px wide box, a 40px float over the first 50px: 6 chars a line
    // beside it (three lines: tops 0, 20, 40 — all start above 50), then 10.
    const bands = [
      { top: 0, bottom: 50, left: 0, right: 40 },
      { top: 50, bottom: Infinity, left: 0, right: 0 },
    ];
    const segments = wrapSegments(bands, 100, 48, fixedLines(48));
    expect(segments).toEqual([
      { start: 0, end: 18, top: 0, left: 0, width: 60, height: 60 },
      { start: 18, end: 48, top: 60, left: 0, width: 100, height: 60 },
    ]);
  });

  test("text that ends beside the float is one short segment", () => {
    const bands = [
      { top: 0, bottom: 200, left: 30, right: 0 },
      { top: 200, bottom: Infinity, left: 0, right: 0 },
    ];
    expect(wrapSegments(bands, 100, 10, fixedLines(10))).toEqual([
      { start: 0, end: 10, top: 0, left: 30, width: 70, height: 40 },
    ]);
  });

  test("a narrow first band still takes a line and moves on", () => {
    const bands = [
      { top: 0, bottom: 5, left: 0, right: 90 },
      { top: 5, bottom: Infinity, left: 0, right: 0 },
    ];
    expect(wrapSegments(bands, 100, 21, fixedLines(21))).toEqual([
      { start: 0, end: 1, top: 0, left: 0, width: 10, height: 20 },
      { start: 1, end: 21, top: 20, left: 0, width: 100, height: 40 },
    ]);
  });

  test("a band that begins below the text's top", () => {
    const bands = [
      { top: 0, bottom: 20, left: 0, right: 0 },
      { top: 20, bottom: 40, left: 0, right: 50 },
      { top: 40, bottom: Infinity, left: 0, right: 0 },
    ];
    expect(wrapSegments(bands, 100, 40, fixedLines(40))).toEqual([
      { start: 0, end: 10, top: 0, left: 0, width: 100, height: 20 },
      { start: 10, end: 15, top: 20, left: 0, width: 50, height: 20 },
      { start: 15, end: 40, top: 40, left: 0, width: 100, height: 60 },
    ]);
  });
});
