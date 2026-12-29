import { expect, test } from "bun:test";
import { clip, layoutOf, readPixels, union } from "./pixels.ts";

test("the usual picture, with a gap at the end of each line", () => {
  // Two lines of two pixels, blue first, 12 bytes from line to line.
  const bytes = Uint8Array.from(
    [
      [1, 2, 3, 0, 4, 5, 6, 0, 9, 9, 9, 9],
      [7, 8, 9, 0, 10, 11, 12, 0, 9, 9, 9, 9],
    ].flat(),
  );
  const frame = { bytes, width: 2, height: 2, stride: 12, format: 0x2002_0888 };
  expect([...readPixels(frame, { x: 0, y: 0, width: 2, height: 2 })]).toEqual(
    [
      [3, 2, 1, 255, 6, 5, 4, 255],
      [9, 8, 7, 255, 12, 11, 10, 255],
    ].flat(),
  );
  expect([...readPixels(frame, { x: 1, y: 1, width: 1, height: 1 })]).toEqual([12, 11, 10, 255]);
});

test("a screen of 65,536 colours", () => {
  // Red, green, blue and white, five, six and five bits.
  const bytes = new Uint8Array(Uint16Array.of(0xf800, 0x07e0, 0x001f, 0xffff).buffer);
  const frame = { bytes, width: 4, height: 1, stride: 8, format: 0x1002_0565 };
  expect([...readPixels(frame, { x: 0, y: 0, width: 4, height: 1 })]).toEqual(
    [[255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]].flat(),
  );
});

test("three bytes a pixel, and red first", () => {
  const three = { bytes: Uint8Array.of(1, 2, 3), width: 1, height: 1, stride: 3 };
  const whole = { x: 0, y: 0, width: 1, height: 1 };
  expect([...readPixels({ ...three, format: 0x1802_0888 }, whole)]).toEqual([3, 2, 1, 255]);
  const four = { bytes: Uint8Array.of(1, 2, 3, 0), width: 1, height: 1, stride: 4 };
  expect([...readPixels({ ...four, format: 0x2003_0888 }, whole)]).toEqual([1, 2, 3, 255]);
  // A palette's numbers are no colours.
  expect(layoutOf(0x0804_0000)).toBe(null);
});

test("what changed stays inside the picture", () => {
  const size = { width: 10, height: 10 };
  expect(clip({ x: -2, y: 8, width: 20, height: 20 }, size)).toEqual({
    x: 0,
    y: 8,
    width: 10,
    height: 2,
  });
  expect(clip({ x: 10, y: 0, width: 5, height: 5 }, size)).toBe(null);
  const a = { x: 1, y: 1, width: 2, height: 2 };
  expect(union(union(null, a), { x: 5, y: 0, width: 1, height: 1 })).toEqual({
    x: 1,
    y: 0,
    width: 5,
    height: 3,
  });
});
