import { test, expect, describe } from 'bun:test';
import {
  MARGIN, COL_W, ROW_H, ICON_H,
  trashBandTop, trashPosition, mainRows,
  clampToMain, cellOf, cellKey, cellPosition, nextFreeSlot,
} from './section-layout.js';

const area = (width, height) => ({ width, height, top: 0, left: 0, right: width, bottom: height });

describe('trash band', () => {
  test('sits one cell above the bottom edge', () => {
    expect(trashBandTop(area(1000, 800))).toBe(800 - MARGIN - ROW_H);
    expect(trashPosition(area(1000, 800))).toEqual({ x: MARGIN, y: 800 - MARGIN - ROW_H });
  });

  test('tracks the viewport height (rises as it shrinks)', () => {
    expect(trashBandTop(area(1000, 800))).toBeGreaterThan(trashBandTop(area(1000, 400)));
  });

  test('never rises above the top margin on a tiny viewport', () => {
    expect(trashBandTop(area(1000, 60))).toBe(MARGIN);
  });
});

describe('mainRows', () => {
  test('shrinks as the viewport shrinks — the core of column wrapping', () => {
    const tall = mainRows(area(1000, 900));
    const short = mainRows(area(1000, 400));
    expect(tall).toBeGreaterThan(short);
    expect(short).toBeGreaterThanOrEqual(1);
  });

  test('always at least one row', () => {
    expect(mainRows(area(1000, 50))).toBe(1);
  });
});

describe('clampToMain', () => {
  test('leaves an in-bounds position untouched', () => {
    expect(clampToMain({ x: 200, y: 200 }, area(1000, 800))).toEqual({ x: 200, y: 200 });
  });

  test('pulls a position out of the trash band', () => {
    const a = area(1000, 800);
    const clamped = clampToMain({ x: MARGIN, y: a.height - 10 }, a);
    // icon bottom (y + ICON_H) must not reach into the band
    expect(clamped.y + ICON_H).toBeLessThanOrEqual(trashBandTop(a));
  });

  test('keeps a far-left / off-screen position on-screen', () => {
    const a = area(1000, 800);
    const clamped = clampToMain({ x: 99999, y: 99999 }, a);
    expect(clamped.x).toBeLessThanOrEqual(a.width);
    expect(clamped.x).toBeGreaterThanOrEqual(0);
    expect(clamped.y).toBeGreaterThanOrEqual(0);
  });

  test('never returns negatives', () => {
    expect(clampToMain({ x: -50, y: -50 }, area(1000, 800))).toEqual({ x: 0, y: 0 });
  });
});

describe('cell helpers', () => {
  test('cellPosition / cellOf round-trip', () => {
    expect(cellOf(cellPosition(0, 0))).toEqual({ col: 0, row: 0 });
    expect(cellOf(cellPosition(2, 3))).toEqual({ col: 2, row: 3 });
  });

  test('cellKey is stable across nearby pixels (40px grid snap)', () => {
    expect(cellKey({ x: MARGIN + 4, y: MARGIN + 4 })).toBe('0,0');
    expect(cellKey({ x: MARGIN + COL_W, y: MARGIN })).toBe('1,0');
  });
});

describe('nextFreeSlot — column-major fill that wraps', () => {
  test('fills the first column top-to-bottom, then wraps to the next column', () => {
    const a = area(1000, 900);
    const rows = mainRows(a);
    const occupied = new Set();
    const placed = [];
    for (let i = 0; i < rows + 2; i++) {
      const p = nextFreeSlot(occupied, a);
      occupied.add(cellKey(p));
      placed.push(cellOf(p));
    }
    // First `rows` land in column 0, rows 0..rows-1
    for (let i = 0; i < rows; i++) expect(placed[i]).toEqual({ col: 0, row: i });
    // The next two wrap into column 1
    expect(placed[rows]).toEqual({ col: 1, row: 0 });
    expect(placed[rows + 1]).toEqual({ col: 1, row: 1 });
  });

  test('skips occupied cells (auto icons flow around pinned ones)', () => {
    const a = area(1000, 900);
    const occupied = new Set(['0,0', '0,1']); // e.g. two pinned icons
    const p = nextFreeSlot(occupied, a);
    expect(cellOf(p)).toEqual({ col: 0, row: 2 });
  });

  test('never places an auto icon into the trash band', () => {
    const a = area(800, 500);
    const occupied = new Set();
    for (let i = 0; i < 40; i++) {
      const p = nextFreeSlot(occupied, a);
      occupied.add(cellKey(p));
      expect(p.y + ICON_H).toBeLessThanOrEqual(trashBandTop(a));
    }
  });

  test('shrinking the viewport forces more columns for the same icon count', () => {
    const count = 8;
    const colsFor = (a) => {
      const occ = new Set();
      let maxCol = 0;
      for (let i = 0; i < count; i++) {
        const p = nextFreeSlot(occ, a);
        occ.add(cellKey(p));
        maxCol = Math.max(maxCol, cellOf(p).col);
      }
      return maxCol + 1;
    };
    expect(colsFor(area(1000, 400))).toBeGreaterThan(colsFor(area(1000, 900)));
  });
});
