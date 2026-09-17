import { describe, expect, test } from "bun:test";
import {
  anchorIndexFor,
  createModel,
  evaluateMesh,
  GRID,
  isSettled,
  MIDDLE_ANCHOR,
  patchPoint,
  restPoint,
  setRect,
  snapToRest,
  stepModel,
  type Rect,
} from "../../sdk/platform/renderer/window-effects-wobbly-model.ts";

const RECT: Rect = { left: 100, top: 80, width: 300, height: 200 };

describe("rest lattice", () => {
  test("a fresh model sits exactly on the rect", () => {
    const m = createModel(RECT);
    expect(m.points).toHaveLength(GRID * GRID);
    expect(isSettled(m)).toBe(true);
    const tl = m.points[0];
    const br = m.points[GRID * GRID - 1];
    expect(tl?.x).toBeCloseTo(RECT.left, 6);
    expect(tl?.y).toBeCloseTo(RECT.top, 6);
    expect(br?.x).toBeCloseTo(RECT.left + RECT.width, 6);
    expect(br?.y).toBeCloseTo(RECT.top + RECT.height, 6);
  });

  test("a settled patch reproduces the rectangle (uniform control net)", () => {
    const m = createModel(RECT);
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [0.5, 0.5],
      [0.25, 0.75],
    ] as const) {
      const p = patchPoint(m, u, v);
      expect(p.x).toBeCloseTo(RECT.left + u * RECT.width, 4);
      expect(p.y).toBeCloseTo(RECT.top + v * RECT.height, 4);
    }
  });

  test("evaluateMesh matches patchPoint on the same grid", () => {
    const m = createModel(RECT);
    const cols = 4;
    const rows = 3;
    const out = new Float32Array((cols + 1) * (rows + 1) * 2);
    evaluateMesh(m, cols, rows, out);
    let k = 0;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const p = patchPoint(m, c / cols, r / rows);
        expect(out[k++]).toBeCloseTo(p.x, 2);
        expect(out[k++]).toBeCloseTo(p.y, 2);
      }
    }
  });
});

describe("anchoring", () => {
  test("the grab point picks the nearest control point", () => {
    expect(anchorIndexFor(RECT, RECT.left, RECT.top)).toBe(0);
    expect(anchorIndexFor(RECT, RECT.left + RECT.width, RECT.top)).toBe(GRID - 1);
    expect(anchorIndexFor(RECT, RECT.left, RECT.top + RECT.height)).toBe(GRID * (GRID - 1));
    // Out-of-rect grabs clamp instead of indexing off the lattice.
    expect(anchorIndexFor(RECT, -5000, -5000)).toBe(0);
    expect(anchorIndexFor(RECT, 5000, 5000)).toBe(GRID * GRID - 1);
  });

  test("the anchor teleports on setRect while the rest lag behind", () => {
    const m = createModel(RECT, 0); // grabbed at the top-left
    setRect(m, { ...RECT, left: RECT.left + 200 });
    expect(m.points[0]?.x).toBeCloseTo(RECT.left + 200, 6);
    // The opposite corner has not moved yet — that lag IS the wobble.
    expect(m.points[GRID * GRID - 1]?.x).toBeCloseTo(RECT.left + RECT.width, 6);
    expect(isSettled(m)).toBe(false);
  });
});

describe("integration", () => {
  test("a displaced lattice settles back onto the rect", () => {
    const m = createModel(RECT, MIDDLE_ANCHOR);
    setRect(m, { ...RECT, left: RECT.left + 240, top: RECT.top + 160 });
    expect(isSettled(m)).toBe(false);

    let guard = 0;
    while (!isSettled(m) && guard < 400) {
      stepModel(m, 16);
      guard++;
    }
    expect(isSettled(m)).toBe(true);
    // ~1s of wobble at most — a jelly that never stops reads as broken.
    expect(guard).toBeLessThan(120);

    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        const p = m.points[r * GRID + c];
        const rest = restPoint(m.rect, r, c);
        expect(p?.x).toBeCloseTo(rest.x, 0);
        expect(p?.y).toBeCloseTo(rest.y, 0);
      }
    }
  });

  test("it actually overshoots — a spring, not a lerp", () => {
    const m = createModel(RECT, 0);
    const far = GRID * GRID - 1;
    const startX = m.points[far]?.x ?? 0;
    setRect(m, { ...RECT, left: RECT.left + 300 });
    const target = restPoint(m.rect, GRID - 1, GRID - 1).x;
    let overshoot = false;
    for (let i = 0; i < 200 && !overshoot; i++) {
      stepModel(m, 16);
      const x = m.points[far]?.x ?? 0;
      if (x > target + 1) overshoot = true;
    }
    expect(startX).toBeLessThan(target);
    expect(overshoot).toBe(true);
  });

  test("stepModel drops the backlog instead of integrating a long stall", () => {
    const m = createModel(RECT, 0);
    setRect(m, { ...RECT, left: RECT.left + 400 });
    expect(stepModel(m, 5)).toBe(5); // under one substep — carried
    expect(stepModel(m, 10_000)).toBe(0); // capped — backlog dropped
  });

  test("snapToRest kills the wobble outright", () => {
    const m = createModel(RECT, 0);
    setRect(m, { ...RECT, top: RECT.top - 300 });
    stepModel(m, 48);
    expect(isSettled(m)).toBe(false);
    snapToRest(m);
    expect(isSettled(m)).toBe(true);
  });
});
