// Unit coverage for drag-math.ts's snap/elastic formulas. Pure — no DOM — so
// it imports cleanly headless per CLAUDE.md's bun-test rule.

import { test, expect } from "bun:test";
import { snapToCell, elasticOffset, snapWithElastic } from "./drag-math.ts";

test("snapToCell: rounds to the nearest multiple of cell", () => {
  expect(snapToCell(0, 10)).toBe(0);
  expect(snapToCell(4, 10)).toBe(0);
  expect(snapToCell(6, 10)).toBe(10);
  // Math.round(-0.4) is -0 (a signed zero, still mathematically 0).
  expect(Object.is(snapToCell(-4, 10), -0) || snapToCell(-4, 10) === 0).toBe(true);
  expect(snapToCell(-6, 10)).toBe(-10);
  expect(snapToCell(25, 10)).toBe(30);
});

test("snapToCell: property — output always lands on a multiple of cell", () => {
  const cell = 10;
  for (let raw = -47; raw <= 53; raw += 1) {
    const snapped = snapToCell(raw, cell);
    expect(Math.abs(snapped % cell)).toBe(0);
  }
});

test("elasticOffset: zero at a snap point", () => {
  expect(elasticOffset(0, 10)).toBe(0);
});

test("elasticOffset: reaches exactly ±half at the clamp boundary", () => {
  expect(elasticOffset(5, 10)).toBe(5);
  expect(elasticOffset(-5, 10)).toBe(-5);
});

test("elasticOffset: clamps beyond the half-cell bound", () => {
  expect(elasticOffset(8, 10)).toBe(5);
  expect(elasticOffset(-8, 10)).toBe(-5);
  expect(elasticOffset(1000, 10)).toBe(5);
});

test("elasticOffset: odd-symmetric (offset(-d) === -offset(d))", () => {
  for (let d = -5; d <= 5; d += 0.5) {
    expect(elasticOffset(-d, 10)).toBeCloseTo(-elasticOffset(d, 10), 10);
  }
});

test("elasticOffset: quadratic — matches d*|d|/half within the bound", () => {
  const cell = 10;
  const half = cell / 2;
  for (let d = -half; d <= half; d += 0.7) {
    expect(elasticOffset(d, cell)).toBeCloseTo((d * Math.abs(d)) / half, 10);
  }
});

test("elasticOffset: continuous — no jump crossing the clamp boundary", () => {
  const cell = 10;
  const half = cell / 2;
  const eps = 1e-6;
  const justInside = elasticOffset(half - eps, cell);
  const atBound = elasticOffset(half, cell);
  const justOutside = elasticOffset(half + eps, cell);
  expect(Math.abs(atBound - justInside)).toBeLessThan(1e-3);
  expect(Math.abs(justOutside - atBound)).toBeLessThan(1e-3);
});

test("elasticOffset: monotonic non-decreasing for d in [0, half]", () => {
  const cell = 10;
  const half = cell / 2;
  let prev = -Infinity;
  for (let d = 0; d <= half; d += 0.25) {
    const v = elasticOffset(d, cell);
    expect(v).toBeGreaterThanOrEqual(prev);
    prev = v;
  }
});

test("snapWithElastic: eased equals snapped exactly at a snap point", () => {
  const r = snapWithElastic(30, 10);
  expect(r.snapped).toBe(30);
  expect(r.offset).toBe(0);
  expect(r.eased).toBe(30);
});

test("snapWithElastic: property — snapped always lands on a multiple of cell", () => {
  const cell = 10;
  for (let raw = -53; raw <= 61; raw += 1) {
    const r = snapWithElastic(raw, cell);
    expect(Math.abs(r.snapped % cell)).toBe(0);
  }
});

test("snapWithElastic: property — eased stays within half a cell of snapped", () => {
  const cell = 10;
  const half = cell / 2;
  for (let raw = -53; raw <= 61; raw += 1) {
    const r = snapWithElastic(raw, cell);
    expect(Math.abs(r.eased - r.snapped)).toBeLessThanOrEqual(half + 1e-9);
  }
});

test("snapWithElastic: matches yore-window.js's hand-derived drag formula", () => {
  // Mirrors js/components/yore-window.js's onMove: snapL = round(cL/CELL)*CELL;
  // dL = clamp(cL - snapL, -half, half); offX = dL*|dL|/half.
  const CELL = 10;
  const half = CELL / 2;
  const cL = 127;
  const snapL = Math.round(cL / CELL) * CELL;
  const dL = Math.max(-half, Math.min(half, cL - snapL));
  const offX = (dL * Math.abs(dL)) / half;
  const r = snapWithElastic(cL, CELL);
  expect(r.snapped).toBe(snapL);
  expect(r.offset).toBeCloseTo(offX, 10);
  expect(r.eased).toBeCloseTo(snapL + offX, 10);
});
