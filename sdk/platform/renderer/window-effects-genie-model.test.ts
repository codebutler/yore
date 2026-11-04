import { expect, test } from "bun:test";
import { buildGeniePositions, COLS, ROWS } from "./window-effects-genie-model.ts";

const vw = 1280,
  vh = 600;
const union = { left: 100, top: 100, width: 400, height: 300 };
const target = { left: 200, top: 560, width: 150, height: 30 };
const at = (out: Float32Array, row: number, col: number) => {
  const k = (row * (COLS + 1) + col) * 2;
  return [out[k], out[k + 1]];
};

test("a member's slice of a cluster genie lands on its own rect at rest", () => {
  // The right half of the cluster: u 0.5..1, the top two thirds: v 0..2/3.
  const out = new Float32Array((COLS + 1) * (ROWS + 1) * 2);
  buildGeniePositions(out, union, target, 0, vw, vh, false, {
    u0: 0.5,
    u1: 1,
    v0: 0,
    v1: 2 / 3,
  });
  const clip = (x: number, y: number) => [(x / vw) * 2 - 1, 1 - (y / vh) * 2];
  for (const [i, n] of at(out, 0, 0).entries()) expect(n).toBeCloseTo(clip(300, 100)[i]!);
  for (const [i, n] of at(out, ROWS, COLS).entries()) expect(n).toBeCloseTo(clip(500, 300)[i]!);
});

test("neighbouring slices share their seam mid-genie", () => {
  // Two members side by side pour into the button as one body: the left
  // slice's right edge is the right slice's left edge at every progress.
  const left = new Float32Array((COLS + 1) * (ROWS + 1) * 2),
    right = new Float32Array((COLS + 1) * (ROWS + 1) * 2);
  for (const p of [0.2, 0.5, 0.8]) {
    buildGeniePositions(left, union, target, p, vw, vh, false, { u0: 0, u1: 0.6, v0: 0, v1: 1 });
    buildGeniePositions(right, union, target, p, vw, vh, false, { u0: 0.6, u1: 1, v0: 0, v1: 1 });
    for (let row = 0; row <= ROWS; row++)
      for (const [i, n] of at(left, row, COLS).entries())
        expect(n).toBeCloseTo(at(right, row, 0)[i]!);
  }
});
