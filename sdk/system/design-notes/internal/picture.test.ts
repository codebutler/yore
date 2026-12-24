import { expect, test } from "bun:test";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { notePicture } from "./picture.ts";

const GREY = [120, 120, 120, 0];
const screen = (width: number, height: number): CanvasPixels => ({
  width,
  height,
  data: new Uint8ClampedArray(Array.from({ length: width * height }, () => GREY).flat()),
});
const at = (picture: CanvasPixels, x: number, y: number): number[] => {
  const start = (y * picture.width + x) * 4;
  return Array.from(picture.data.subarray(start, start + 4));
};

test("the whole screen, with the target framed and left as it is", () => {
  const picture = notePicture(screen(100, 80), {
    logicalWidth: 100,
    logicalHeight: 80,
    target: { x: 40, y: 30, width: 20, height: 10 },
    window: null,
    secrets: [],
  });
  expect([picture.width, picture.height]).toEqual([100, 80]);
  expect(at(picture, 50, 35)).toEqual([120, 120, 120, 255]);
  expect(at(picture, 40, 30)).toEqual([120, 120, 120, 255]);
  expect(at(picture, 39, 35)).toEqual([255, 255, 255, 255]);
  expect(at(picture, 38, 35)).toEqual([255, 0, 128, 255]);
  expect(at(picture, 62, 35)).toEqual([255, 0, 128, 255]);
});

test("a secret is black to its edges, on a denser screen too", () => {
  const picture = notePicture(screen(200, 160), {
    logicalWidth: 100,
    logicalHeight: 80,
    target: { x: 0, y: 0, width: 5, height: 5 },
    window: null,
    secrets: [{ x: 40, y: 30, width: 20, height: 10 }],
  });
  for (const [x, y] of [
    [80, 60],
    [119, 60],
    [80, 79],
    [119, 79],
  ] as const)
    expect(at(picture, x, y)).toEqual([0, 0, 0, 255]);
  expect(at(picture, 130, 70)).toEqual([120, 120, 120, 255]);
});

test("it is cut to the window, and to what of it is on the screen", () => {
  const options = {
    logicalWidth: 200,
    logicalHeight: 160,
    target: { x: 60, y: 60, width: 10, height: 10 },
    secrets: [],
  };
  const inside = notePicture(screen(200, 160), {
    ...options,
    window: { x: 50, y: 50, width: 60, height: 40 },
  });
  expect([inside.width, inside.height]).toEqual([60 + 32, 40 + 32]);
  const edge = notePicture(screen(200, 160), {
    ...options,
    window: { x: 50, y: 50, width: 600, height: 400 },
  });
  expect([edge.width, edge.height]).toEqual([200 - 34, 160 - 34]);
});
