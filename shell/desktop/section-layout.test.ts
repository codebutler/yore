import { test, expect, describe } from "bun:test";
import {
  MARGIN,
  MOBILE_MARGIN,
  COL_W,
  ROW_H,
  ICON_W,
  ICON_H,
  trashBandTop,
  trashPosition,
  mainRows,
  clampToMain,
  cellOf,
  cellKey,
  cellPosition,
  snapToCell,
  nextFreeSlot,
  resolvePositions,
} from "./section-layout.ts";

const area = (width: number, height: number) => ({
  width,
  height,
  top: 0,
  left: 0,
  right: width,
  bottom: height,
});

describe("trash band", () => {
  test("sits one cell above the bottom edge", () => {
    expect(trashBandTop(area(1000, 800))).toBe(800 - MARGIN - ROW_H);
    expect(trashPosition(area(1000, 800))).toEqual({ x: MARGIN, y: 800 - MARGIN - ROW_H });
  });

  test("tracks the viewport height (rises as it shrinks)", () => {
    expect(trashBandTop(area(1000, 800))).toBeGreaterThan(trashBandTop(area(1000, 400)));
  });

  test("never rises above the top margin on a tiny viewport", () => {
    expect(trashBandTop(area(1000, 60))).toBe(MARGIN);
  });
});

describe("mainRows", () => {
  test("shrinks as the viewport shrinks — the core of column wrapping", () => {
    const tall = mainRows(area(1000, 900));
    const short = mainRows(area(1000, 400));
    expect(tall).toBeGreaterThan(short);
    expect(short).toBeGreaterThanOrEqual(1);
  });

  test("always at least one row", () => {
    expect(mainRows(area(1000, 50))).toBe(1);
  });
});

describe("clampToMain", () => {
  test("leaves an in-bounds position untouched", () => {
    expect(clampToMain({ x: 200, y: 200 }, area(1000, 800))).toEqual({ x: 200, y: 200 });
  });

  test("pulls a position out of the trash band", () => {
    const a = area(1000, 800);
    const clamped = clampToMain({ x: MARGIN, y: a.height - 10 }, a);
    // icon bottom (y + ICON_H) must not reach into the band
    expect(clamped.y + ICON_H).toBeLessThanOrEqual(trashBandTop(a));
  });

  test("keeps a far-left / off-screen position on-screen", () => {
    const a = area(1000, 800);
    const clamped = clampToMain({ x: 99999, y: 99999 }, a);
    expect(clamped.x).toBeLessThanOrEqual(a.width);
    expect(clamped.x).toBeGreaterThanOrEqual(0);
    expect(clamped.y).toBeGreaterThanOrEqual(0);
  });

  test("never returns negatives", () => {
    expect(clampToMain({ x: -50, y: -50 }, area(1000, 800))).toEqual({ x: 0, y: 0 });
  });
});

describe("cell helpers", () => {
  test("cellPosition / cellOf round-trip", () => {
    expect(cellOf(cellPosition(0, 0))).toEqual({ col: 0, row: 0 });
    expect(cellOf(cellPosition(2, 3))).toEqual({ col: 2, row: 3 });
  });

  test("cellKey is stable across nearby pixels (40px grid snap)", () => {
    expect(cellKey({ x: MARGIN + 4, y: MARGIN + 4 })).toBe("0,0");
    expect(cellKey({ x: MARGIN + COL_W, y: MARGIN })).toBe("1,0");
  });

  test("snapToCell lands on the icon cell origin, not the 40px drag grid", () => {
    expect(snapToCell({ x: 50, y: 50 }, area(1200, 900))).toEqual(cellPosition(0, 0));
    expect(snapToCell({ x: 136, y: 120 }, area(1200, 900))).toEqual(cellPosition(1, 1));
    expect(snapToCell({ x: 40, y: 200 }, area(1200, 900))).toEqual(cellPosition(0, 2));
    // A 40px-grid point that is not a cell origin still rounds to one.
    expect(snapToCell({ x: 80, y: 80 }, area(1200, 900))).toEqual(cellPosition(0, 1));
  });
});

describe("nextFreeSlot — column-major fill that wraps", () => {
  test("fills the first column top-to-bottom, then wraps to the next column", () => {
    const a = area(1000, 900);
    const rows = mainRows(a);
    const occupied = new Set<string>();
    const placed: Array<ReturnType<typeof cellOf>> = [];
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

  test("skips occupied cells (auto icons flow around pinned ones)", () => {
    const a = area(1000, 900);
    const occupied = new Set(["0,0", "0,1"]); // e.g. two pinned icons
    const p = nextFreeSlot(occupied, a);
    expect(cellOf(p)).toEqual({ col: 0, row: 2 });
  });

  test("never places an auto icon into the trash band", () => {
    const a = area(800, 500);
    const occupied = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const p = nextFreeSlot(occupied, a);
      occupied.add(cellKey(p));
      expect(p.y + ICON_H).toBeLessThanOrEqual(trashBandTop(a));
    }
  });

  test("shrinking the viewport forces more columns for the same icon count", () => {
    const count = 8;
    const colsFor = (a: ReturnType<typeof area>) => {
      const occ = new Set<string>();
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

// Returns true if no two positions share a pixel spot.
function noPiles(positions: readonly { x: number; y: number }[]) {
  const seen = new Set<string>();
  for (const p of positions) {
    const k = `${String(p.x)}|${String(p.y)}`;
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

describe("resolvePositions — free placement without piling", () => {
  test("honors saved positions that fit and are distinct", () => {
    const a = area(1200, 900);
    const items = [
      { savedPos: { x: 40, y: 200 } },
      { savedPos: { x: 40, y: 360 } },
      { savedPos: { x: 200, y: 40 } },
    ];
    const out = resolvePositions(items, a);
    expect(out[0]).toEqual({ x: 40, y: 200 });
    expect(out[1]).toEqual({ x: 40, y: 360 });
    expect(out[2]).toEqual({ x: 200, y: 40 });
  });

  test("auto-flows icons without a saved position", () => {
    const a = area(1200, 900);
    const out = resolvePositions([{ savedPos: null }, { savedPos: null }], a);
    expect(cellOf(out[0])).toEqual({ col: 0, row: 0 });
    expect(cellOf(out[1])).toEqual({ col: 0, row: 1 });
  });

  test("two icons saved to the SAME spot do not pile — the second reflows", () => {
    const a = area(1200, 900);
    const out = resolvePositions(
      [{ savedPos: { x: 200, y: 200 } }, { savedPos: { x: 200, y: 200 } }],
      a,
    );
    expect(out[0]).toEqual({ x: 200, y: 200 });
    expect(out[1]).not.toEqual(out[0]);
    expect(noPiles(out)).toBe(true);
  });

  test("saved positions below a shrunken trash band re-flow instead of stacking", () => {
    // Six icons saved down a column (y=200..600). Shrink so the band rises
    // above most of them; clamping alone would stack them at one maxY.
    const items = [200, 280, 360, 440, 520, 600].map((y) => ({ savedPos: { x: 40, y } }));
    const out = resolvePositions(items, area(1200, 360));
    expect(noPiles(out)).toBe(true);
    // Every icon stays above the trash band.
    for (const p of out) expect(p.y + ICON_H).toBeLessThanOrEqual(trashBandTop(area(1200, 360)));
  });

  test("an out-of-bounds icon is nudged in-place, not bounced to another column", () => {
    // y=700 is below the band on an 800-tall area; it should clamp UP to
    // the band edge but keep its column (x=40), not jump to a new column.
    const a = area(1200, 800);
    const out = resolvePositions([{ savedPos: { x: 40, y: 700 } }], a);
    expect(out[0].x).toBe(40);
    expect(out[0].y + ICON_H).toBeLessThanOrEqual(trashBandTop(a));
  });

  test("an exactly-placed icon is never displaced by an earlier nudged icon", () => {
    const a = area(1200, 800);
    // item 0 (earlier) is out of bounds and clamps onto item 1's exact
    // cell; item 1 must keep its valid spot, item 0 reflows instead.
    const exactY = trashBandTop(a) - ICON_H; // top-most spot still fully above the band
    const out = resolvePositions(
      [
        { savedPos: { x: 40, y: 100000 } }, // nudges to the band edge (== exactY)
        { savedPos: { x: 40, y: exactY } }, // already valid — must stay
      ],
      a,
    );
    expect(out[1]).toEqual({ x: 40, y: exactY });
    expect(out[0]).not.toEqual(out[1]);
    expect(noPiles(out)).toBe(true);
  });

  test("mix of placed + unplaced never piles", () => {
    const a = area(1000, 500);
    const items = [
      { savedPos: null }, // PC
      { savedPos: null }, // Network
      { savedPos: { x: 40, y: 200 } }, // fits
      { savedPos: { x: 40, y: 600 } }, // below band → reflow
      { savedPos: null },
      { savedPos: { x: 40, y: 600 } }, // also below band → reflow elsewhere
    ];
    const out = resolvePositions(items, a);
    expect(noPiles(out)).toBe(true);
    for (const p of out) expect(p.y + ICON_H).toBeLessThanOrEqual(trashBandTop(a));
  });
});

describe("mobile layout — phone-friendly 4-column left-to-right grid", () => {
  test("arranges icons left-to-right across 4 columns on 390px phone", () => {
    const a = area(390, 800);
    const items = Array.from({ length: 6 }, () => ({ savedPos: null }));
    const out = resolvePositions(items, a, { mobile: true });
    // Convert right-anchored x to visual left coordinate: left = width - x - ICON_W
    const lefts = out.map((p) => a.width - p.x - ICON_W);
    // Row 0: 4 icons flowing left-to-right
    expect(out[0].y).toBe(MOBILE_MARGIN);
    expect(out[1].y).toBe(MOBILE_MARGIN);
    expect(out[2].y).toBe(MOBILE_MARGIN);
    expect(out[3].y).toBe(MOBILE_MARGIN);
    expect(lefts[0]).toBeLessThan(lefts[1]);
    expect(lefts[1]).toBeLessThan(lefts[2]);
    expect(lefts[2]).toBeLessThan(lefts[3]);
    // All 4 columns stay on screen without horizontal overlap
    for (let i = 0; i < 4; i++) {
      const left = lefts[i];
      if (left === undefined) throw new Error("expected left coordinate");
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + ICON_W).toBeLessThanOrEqual(a.width);
    }
    for (let i = 0; i < 3; i++) {
      const left = lefts[i];
      const nextLeft = lefts[i + 1];
      if (left === undefined || nextLeft === undefined) throw new Error("expected left coordinate");
      expect(left + ICON_W).toBeLessThanOrEqual(nextLeft);
    }
    // Row 1 starts back at column 0
    expect(out[4].y).toBe(MOBILE_MARGIN + ROW_H);
    expect(lefts[4]).toBe(lefts[0]);
    expect(lefts[5]).toBe(lefts[1]);
    expect(noPiles(out)).toBe(true);
  });

  test("fits 4 columns cleanly without overlap on 360px small phone", () => {
    const a = area(360, 696);
    const items = Array.from({ length: 4 }, () => ({ savedPos: null }));
    const out = resolvePositions(items, a, { mobile: true });
    const lefts = out.map((p) => a.width - p.x - ICON_W);
    for (let i = 0; i < 4; i++) {
      const left = lefts[i];
      if (left === undefined) throw new Error("expected left coordinate");
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + ICON_W).toBeLessThanOrEqual(a.width);
    }
    for (let i = 0; i < 3; i++) {
      const left = lefts[i];
      const nextLeft = lefts[i + 1];
      if (left === undefined || nextLeft === undefined) throw new Error("expected left coordinate");
      expect(left + ICON_W).toBeLessThanOrEqual(nextLeft);
    }
  });

  test("places Trash neatly bottom-right above the bottom margin", () => {
    const a = area(390, 800);
    const trash = trashPosition(a, { mobile: true });
    expect(trash.y).toBe(a.height - MOBILE_MARGIN - ROW_H);
    // Aligns with the rightmost grid column margin
    expect(trash.x).toBeGreaterThanOrEqual(0);
    expect(trash.x).toBeLessThanOrEqual(20);
  });
});
