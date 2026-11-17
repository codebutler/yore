import { describe, expect, test } from "bun:test";
import { colorBytes, ellipseStamps, lineStamps, rectStamps } from "./pixel.ts";
import { Color } from "./color.ts";

describe("colorBytes", () => {
  test("reads a fixed colour's RGBA bytes", () => {
    expect(colorBytes(Color.rgb(1, 2, 3))).toEqual([1, 2, 3, 255]);
    expect(colorBytes(Color.rgb(1, 2, 3).withOpacity(0))).toEqual([1, 2, 3, 0]);
  });
});

test("flood fill matches all four straight RGBA channels and stays in its connected region", async () => {
  const { floodFill, stampBounds } = await import("./pixel.ts");
  const pixels = {
    width: 3,
    height: 2,
    data: Uint8ClampedArray.from([
      12, 34, 56, 0, 12, 34, 56, 0, 12, 34, 56, 1, 90, 80, 70, 0, 12, 34, 56, 0, 12, 34, 56, 1,
    ]),
  };
  floodFill(pixels, 0, 0, "#abcdef");
  expect(Array.from(pixels.data)).toEqual([
    171, 205, 239, 255, 171, 205, 239, 255, 12, 34, 56, 1, 90, 80, 70, 0, 171, 205, 239, 255, 12,
    34, 56, 1,
  ]);
  const unchanged = pixels.data.slice();
  floodFill(pixels, 0, 0, "#abcdef");
  floodFill(pixels, -1, 0, "#000000");
  expect(pixels.data).toEqual(unchanged);
  expect(stampBounds(4, 5, 3)).toEqual({ x: 3, y: 4, width: 3, height: 3 });
});

test("line, rectangle and ellipse stamps are hard-edged size×size squares", () => {
  expect(lineStamps(0, 0, 2, 0, 1)).toEqual([
    { x: 0, y: 0, width: 1, height: 1 },
    { x: 1, y: 0, width: 1, height: 1 },
    { x: 2, y: 0, width: 1, height: 1 },
  ]);
  expect(lineStamps(5, 5, 5, 5, 3)).toEqual([{ x: 4, y: 4, width: 3, height: 3 }]);
  const outline = rectStamps(0, 0, 2, 2, 1).map(({ x, y }) => `${String(x)},${String(y)}`);
  expect(new Set(outline)).toEqual(
    new Set(["0,0", "1,0", "2,0", "2,1", "2,2", "1,2", "0,2", "0,1"]),
  );
  expect(ellipseStamps(0, 0, 0, 10, 1)).toEqual([]);
  const ring = ellipseStamps(0, 0, 10, 10, 1);
  expect(ring.every(({ x, y }) => Math.abs(Math.hypot(x - 5, y - 5) - 5) <= 1)).toBe(true);
});
