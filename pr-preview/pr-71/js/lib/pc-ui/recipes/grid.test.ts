// Carried from branch claude/jolly-sagan-aH8AO (js/lib/pc-ui-recipes/grid.test.js).
import { test, expect } from "bun:test";
import {
  fr,
  px,
  percent,
  minmax,
  auto,
  trackToCss,
  tracksToCss,
  placementToCss,
  normalizeGap,
  FR,
  PX,
  PERCENT,
  MINMAX,
  AUTO,
} from "./grid.ts";

// ── factories ────────────────────────────────────────────────────────

test("fr/px/percent/minmax/auto produce tagged objects", () => {
  expect(fr(1)).toEqual({ kind: FR, value: 1 });
  expect(px(120)).toEqual({ kind: PX, value: 120 });
  expect(percent(50)).toEqual({ kind: PERCENT, value: 50 });
  expect(auto()).toEqual({ kind: AUTO });
  expect(minmax(px(100), fr(2))).toEqual({
    kind: MINMAX,
    min: { kind: PX, value: 100 },
    max: { kind: FR, value: 2 },
  });
});

// ── trackToCss ───────────────────────────────────────────────────────

test("trackToCss stringifies helpers", () => {
  expect(trackToCss(fr(1))).toBe("1fr");
  expect(trackToCss(fr(2.5))).toBe("2.5fr");
  expect(trackToCss(px(120))).toBe("120px");
  expect(trackToCss(percent(50))).toBe("50%");
  expect(trackToCss(auto())).toBe("auto");
  expect(trackToCss(minmax(px(100), fr(1)))).toBe("minmax(100px, 1fr)");
});

test("trackToCss passes through strings", () => {
  expect(trackToCss("1fr")).toBe("1fr");
  expect(trackToCss("minmax(100px, 1fr)")).toBe("minmax(100px, 1fr)");
  expect(trackToCss("auto")).toBe("auto");
});

test("trackToCss treats bare numbers as fr", () => {
  expect(trackToCss(3)).toBe("3fr");
  expect(trackToCss(0.5)).toBe("0.5fr");
});

test("trackToCss handles nested minmax", () => {
  expect(trackToCss(minmax(percent(20), minmax(px(100), fr(1))))).toBe(
    "minmax(20%, minmax(100px, 1fr))",
  );
});

test("trackToCss falls back to 'auto' for unknown shapes", () => {
  expect(trackToCss(null)).toBe("auto");
  // @ts-expect-error — intentionally bogus track kind (runtime fallback).
  expect(trackToCss({ kind: "bogus", value: 5 })).toBe("auto");
});

// ── tracksToCss ──────────────────────────────────────────────────────

test("tracksToCss(N) → repeat shorthand", () => {
  expect(tracksToCss(4)).toBe("repeat(4, 1fr)");
  expect(tracksToCss(1)).toBe("repeat(1, 1fr)");
});

test("tracksToCss(string) → pass-through", () => {
  expect(tracksToCss("1fr 2fr")).toBe("1fr 2fr");
  expect(tracksToCss("repeat(3, 1fr)")).toBe("repeat(3, 1fr)");
});

test("tracksToCss(array) → space-joined", () => {
  expect(tracksToCss([fr(1), fr(2), fr(1)])).toBe("1fr 2fr 1fr");
  expect(tracksToCss([px(120), fr(1), px(200)])).toBe("120px 1fr 200px");
  expect(tracksToCss([minmax(px(100), fr(1)), auto()])).toBe("minmax(100px, 1fr) auto");
});

test("tracksToCss(null/undefined) → undefined", () => {
  expect(tracksToCss(null)).toBeUndefined();
  expect(tracksToCss(undefined)).toBeUndefined();
});

// ── placementToCss ───────────────────────────────────────────────────

test("placementToCss handles all the documented shapes", () => {
  expect(placementToCss(2)).toBe("2");
  expect(placementToCss({ start: 2 })).toBe("2");
  expect(placementToCss({ start: 2, span: 3 })).toBe("2 / span 3");
  expect(placementToCss({ start: 2, end: 5 })).toBe("2 / 5");
  expect(placementToCss({ span: 2 })).toBe("span 2");
  expect(placementToCss("2 / 4")).toBe("2 / 4");
});

test("placementToCss returns undefined for empty / null", () => {
  expect(placementToCss(null)).toBeUndefined();
  expect(placementToCss(undefined)).toBeUndefined();
  expect(placementToCss({})).toBeUndefined();
});

test("placementToCss prefers start+span over start+end when both present", () => {
  // (One-off pinning the resolution order: span wins.)
  expect(placementToCss({ start: 2, span: 3, end: 5 })).toBe("2 / span 3");
});

// ── normalizeGap ─────────────────────────────────────────────────────

test("normalizeGap collapses single number to both axes", () => {
  expect(normalizeGap(8)).toEqual({ column: 8, row: 8 });
  expect(normalizeGap(0)).toEqual({ column: 0, row: 0 });
});

test("normalizeGap maps {x, y} → {column, row}", () => {
  expect(normalizeGap({ x: 4, y: 12 })).toEqual({ column: 4, row: 12 });
  expect(normalizeGap({ x: 0, y: 8 })).toEqual({ column: 0, row: 8 });
});

test("normalizeGap missing axes default to 0", () => {
  expect(normalizeGap({ x: 4 })).toEqual({ column: 4, row: 0 });
  expect(normalizeGap({ y: 8 })).toEqual({ column: 0, row: 8 });
});

test("normalizeGap(null/undefined) → null", () => {
  expect(normalizeGap(null)).toBeNull();
  expect(normalizeGap(undefined)).toBeNull();
});
