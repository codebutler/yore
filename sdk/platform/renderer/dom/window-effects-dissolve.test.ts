import { describe, expect, test } from "bun:test";
import { dissolveOrigin, gridCells, gridSeeds, quadCorners } from "./window-effects-dissolve.ts";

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

describe("quadCorners", () => {
  const rect = { left: 100, top: 50, width: 400, height: 300 };
  const vw = 1000;
  const vh = 500;

  test("no tilt is the flat quad with w = 1", () => {
    const q = quadCorners(rect, vw, vh, 0);
    expect(q.length).toBe(24);
    // top-left
    expect(q[0]).toBeCloseTo((100 / vw) * 2 - 1);
    expect(q[1]).toBeCloseTo(1 - (50 / vh) * 2);
    expect(q[3]).toBe(1);
    // bottom-right (third vertex)
    expect(q[8]).toBeCloseTo((500 / vw) * 2 - 1);
    expect(q[9]).toBeCloseTo(1 - (350 / vh) * 2);
    expect(q[11]).toBe(1);
  });

  test("tilting hinges on the top edge and pushes the bottom back", () => {
    const flat = quadCorners(rect, vw, vh, 0);
    const tilted = quadCorners(rect, vw, vh, 6, 1200);
    // Top corners are untouched.
    for (const i of [0, 1, 3, 4, 5, 7]) expect(tilted[i]).toBeCloseTo(flat[i] as number);
    // Bottom-right: farther away (w > 1), drawn higher and nearer the centre
    // line once divided by w.
    const w = tilted[11] as number;
    expect(w).toBeGreaterThan(1);
    const x = (tilted[8] as number) / w;
    const y = (tilted[9] as number) / w;
    expect(x).toBeLessThan(flat[8] as number); // right edge pulled left toward centre
    expect(y).toBeGreaterThan(flat[9] as number); // NDC y up = screen y toward the top
    // Bottom-left mirrors: pulled right toward the centre.
    const bl = 20;
    const wl = tilted[bl + 3] as number;
    expect((tilted[bl] as number) / wl).toBeGreaterThan(flat[bl] as number);
  });
});

describe("grid seeds", () => {
  test("small windows get minPx cells; big ones grow cells to fit maxCells", () => {
    const grid = { minPx: 2.5, maxCells: 90000 };
    expect(gridCells({ left: 0, top: 0, width: 400, height: 300 }, grid)).toEqual({
      cols: 160,
      rows: 120,
    });
    const big = gridCells({ left: 0, top: 0, width: 1920, height: 1080 }, grid);
    expect(big.cols * big.rows).toBeLessThanOrEqual(grid.maxCells);
    expect(1920 / big.cols).toBeGreaterThanOrEqual(grid.minPx);
    expect(1080 / big.rows).toBeGreaterThanOrEqual(grid.minPx);
    expect(big.cols / big.rows).toBeCloseTo(1920 / 1080, 1);
    // round() of both axes would be 316×285 = 90060, over the cap.
    const tight = gridCells(
      { left: 0, top: 0, width: 1000, height: 900 },
      {
        minPx: 1,
        maxCells: 90000,
      },
    );
    expect(tight.cols * tight.rows).toBeLessThanOrEqual(90000);
    expect(1000 / tight.cols).toBeGreaterThanOrEqual(1);
    expect(900 / tight.rows).toBeGreaterThanOrEqual(1);
  });

  test("one seed per cell, centered, tiling the whole window", () => {
    const seeds = gridSeeds(win, 4, 2, () => 0.5);
    expect(seeds.length).toBe(4 * 2 * 4);
    expect([seeds[0], seeds[1]]).toEqual([0.125, 0.25]);
    const last = seeds.length - 4;
    expect([seeds[last], seeds[last + 1]]).toEqual([0.875, 0.75]);
    expect(seeds[2]).toBeCloseTo(0.5); // jitter is the noise mix
  });
});
