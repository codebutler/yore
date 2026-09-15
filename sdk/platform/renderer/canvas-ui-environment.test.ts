import { expect, test } from "bun:test";
import { requestCanvasPointerStreamCapture } from "./canvas-ui-environment.ts";

test("canvas pointer-stream capture reports only observed confirmation", () => {
  const requested: number[] = [];
  const canvas = {
    setPointerCapture: (pointerId: number) => requested.push(pointerId),
    hasPointerCapture: (pointerId: number) => pointerId === 7,
  };
  expect(requestCanvasPointerStreamCapture(canvas, 7)).toBe("confirmed");
  expect(requestCanvasPointerStreamCapture(canvas, 8)).toBe("refused");
  expect(requested).toEqual([7, 8]);
});

test("canvas pointer-stream capture turns a host exception into refusal", () => {
  const canvas = {
    setPointerCapture: () => {
      throw new Error("injected capture failure");
    },
    hasPointerCapture: () => {
      throw new Error("must not inspect after failure");
    },
  };
  expect(requestCanvasPointerStreamCapture(canvas, 9)).toBe("refused");
});
