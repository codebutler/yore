import { describe, expect, test } from "bun:test";
import { dissolveOrigin } from "./window-effects-dissolve.ts";

const win = { left: 100, top: 50, width: 400, height: 300 };

describe("dissolveOrigin", () => {
  test("no origin keeps the linear sweep", () => {
    expect(dissolveOrigin(win, null)).toBeNull();
    expect(dissolveOrigin(win, undefined)).toBeNull();
  });

  test("a titlebar close button starts the fire at its center", () => {
    // 20×20 button in the top-right corner, centered 10px in from each edge.
    const o = dissolveOrigin(win, { left: 480, top: 50, width: 20, height: 20 });
    expect(o).not.toBeNull();
    expect(o?.u).toBeCloseTo(390 / 400);
    expect(o?.v).toBeCloseTo(10 / 300);
    expect(o?.near).toBe(0);
    // Farthest point is the bottom-left corner.
    expect(o?.far).toBeCloseTo(Math.hypot(390, 290));
  });

  test("an origin outside the rect starts at the nearest edge", () => {
    const o = dissolveOrigin(win, { left: 540, top: 190, width: 0, height: 0 });
    expect(o?.near).toBeCloseTo(40);
    // Farthest point is the bottom-left corner (x 440 left, y 160 down).
    expect(o?.far).toBeCloseTo(Math.hypot(440, 160));
  });
});
