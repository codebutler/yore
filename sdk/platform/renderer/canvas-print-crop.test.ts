import { expect, test } from "bun:test";
import { canvasPrintCrop } from "./canvas-print-crop.ts";

const canvas = { width: 200, height: 100 };

test("an on-canvas widget copies its own box", () => {
  expect(canvasPrintCrop({ left: 10, top: 4, width: 30, height: 12 }, canvas, 1)).toEqual({
    sx: 10,
    sy: 4,
    sw: 30,
    sh: 12,
    cssWidth: 30,
    cssHeight: 12,
  });
});

test("a widget past the top-left edge drops the off-canvas strip", () => {
  // Visible slice is 40×8 starting at the origin, not 50×12 of the neighbor.
  expect(canvasPrintCrop({ left: -10, top: -4, width: 50, height: 12 }, canvas, 1)).toEqual({
    sx: 0,
    sy: 0,
    sw: 40,
    sh: 8,
    cssWidth: 40,
    cssHeight: 8,
  });
});

test("a widget larger than the canvas sizes the snapshot to the visible slice", () => {
  expect(canvasPrintCrop({ left: 0, top: 0, width: 500, height: 400 }, canvas, 2)).toEqual({
    sx: 0,
    sy: 0,
    sw: 200,
    sh: 100,
    cssWidth: 100,
    cssHeight: 50,
  });
});

test("a widget that misses the canvas has nothing to print", () => {
  expect(canvasPrintCrop({ left: -40, top: 0, width: 10, height: 10 }, canvas, 1)).toBeNull();
});
