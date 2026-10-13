import { describe, expect, test } from "bun:test";
import { colorBytes, rasterizeRects } from "./pixel.ts";
import { Color } from "./color.ts";

describe("rasterizeRects", () => {
  test("paints a solid rectangle into the buffer", () => {
    const { data } = rasterizeRects(4, 4, [
      { x: 1, y: 1, width: 2, height: 2, color: Color.rgb(255, 0, 0) },
    ]);
    expect(Array.from(data.slice((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(data.slice(0, 4))).toEqual([0, 0, 0, 0]);
  });

  test("clips rectangles to the buffer bounds", () => {
    const { data } = rasterizeRects(2, 2, [
      { x: -1, y: -1, width: 3, height: 3, color: Color.rgb(10, 20, 30) },
    ]);
    for (let i = 0; i < data.length; i += 4) {
      expect(Array.from(data.slice(i, i + 4))).toEqual([10, 20, 30, 255]);
    }
  });

  test("alpha-blends a later translucent rectangle over an earlier opaque one", () => {
    const { data } = rasterizeRects(1, 1, [
      { x: 0, y: 0, width: 1, height: 1, color: Color.rgb(0, 0, 0) },
      { x: 0, y: 0, width: 1, height: 1, color: Color.rgb(255, 255, 255).withOpacity(0.5) },
    ]);
    expect(Array.from(data)).toEqual([128, 128, 128, 255]);
  });

  test("a translucent rectangle on an empty pixel keeps its colour", () => {
    const { data } = rasterizeRects(1, 1, [
      { x: 0, y: 0, width: 1, height: 1, color: Color.rgb(200, 100, 50).withOpacity(0.5) },
    ]);
    expect(Array.from(data)).toEqual([200, 100, 50, 128]);
  });

  test("two translucent rectangles composite source-over", () => {
    const { data } = rasterizeRects(1, 1, [
      { x: 0, y: 0, width: 1, height: 1, color: Color.rgb(255, 0, 0).withOpacity(0.5) },
      { x: 0, y: 0, width: 1, height: 1, color: Color.rgb(0, 0, 255).withOpacity(0.5) },
    ]);
    // alpha ≈ 0.75 (128/255 each); colour (blue·0.5 + red·0.5·0.5) / 0.75
    expect(Array.from(data)).toEqual([85, 0, 170, 192]);
  });

  test("a fractional edge paints its pixel at the covered fraction", () => {
    const { data } = rasterizeRects(3, 1, [
      { x: 0.5, y: 0, width: 1.75, height: 1, color: Color.rgb(0, 0, 0) },
    ]);
    expect(Array.from(data.slice(0, 4))).toEqual([0, 0, 0, 128]);
    expect(Array.from(data.slice(4, 8))).toEqual([0, 0, 0, 255]);
    expect(Array.from(data.slice(8, 12))).toEqual([0, 0, 0, 64]);
  });

  test("a 1px line centred on a pixel boundary is two half-strength rows", () => {
    const { data } = rasterizeRects(1, 4, [
      { x: 0, y: 1.5, width: 1, height: 1, color: Color.rgb(255, 255, 255) },
    ]);
    expect(Array.from(data, (v, i) => (i % 4 === 3 ? v : -1)).filter((v) => v >= 0)).toEqual([
      0, 128, 128, 0,
    ]);
  });
});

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
