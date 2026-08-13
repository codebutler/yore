// Unit tests for the CardTable geometry half — the slot/fan/footprint math the
// four solitaire variants and Hearts position every card with. The values
// asserted here are the pre-widget js/card-engine/pile.ts + dnd.ts behavior
// (Spider's maxHeight compression, Klondike's face-down fan, dnd's 12px drop
// margin), pinned so the widget port can't drift them.

import { describe, expect, test } from "bun:test";
import {
  BOARD_PAD,
  CARD_H,
  CARD_W,
  DOWN_FAN,
  effectiveFan,
  isRedSuit,
  nextSlotRect,
  pickHitPile,
  pileFootprintRect,
  pileSlotPos,
  pyramidSlotPos,
  rankLabel,
  type GeomPile,
  type PyramidLayout,
} from "./card-table-geom.ts";

function pile(over: Partial<GeomPile> = {}): GeomPile {
  return { x: 0, y: 0, fan: 0, fanX: 0, cards: [], ...over };
}
const up = { faceUp: true };
const down = { faceUp: false };

describe("rank/suit vocabulary", () => {
  test("rankLabel maps courts and aces, passes numbers through", () => {
    expect(rankLabel(1)).toBe("A");
    expect(rankLabel(11)).toBe("J");
    expect(rankLabel(12)).toBe("Q");
    expect(rankLabel(13)).toBe("K");
    expect(rankLabel(7)).toBe("7");
  });
  test("isRedSuit", () => {
    expect(isRedSuit("♥")).toBe(true);
    expect(isRedSuit("♦")).toBe(true);
    expect(isRedSuit("♠")).toBe(false);
    expect(isRedSuit("♣")).toBe(false);
  });
});

describe("pileSlotPos", () => {
  test("no fan: every slot at the pile origin", () => {
    const p = pile({ x: 40, y: 30, cards: [up, up, up] });
    expect(pileSlotPos(p, 0)).toEqual({ x: 40, y: 30 });
    expect(pileSlotPos(p, 3)).toEqual({ x: 40, y: 30 });
  });
  test("vertical fan counts full fan for face-up, DOWN_FAN for face-down", () => {
    const p = pile({ fan: 22, cards: [down, down, up, up] });
    expect(pileSlotPos(p, 0)).toEqual({ x: 0, y: 0 });
    expect(pileSlotPos(p, 2).y).toBe(2 * DOWN_FAN);
    expect(pileSlotPos(p, 4).y).toBe(2 * DOWN_FAN + 2 * 22);
  });
  test("horizontal fan (waste fanX)", () => {
    const p = pile({ x: 76, fanX: 14, cards: [up, up, up] });
    expect(pileSlotPos(p, 2)).toEqual({ x: 76 + 28, y: 0 });
  });
  test("index past the end treats missing cards as face-up", () => {
    const p = pile({ fan: 22, cards: [up] });
    expect(pileSlotPos(p, 2).y).toBe(44);
  });
});

describe("effectiveFan (Spider's maxHeight compression)", () => {
  test("natural fan when the column fits", () => {
    const p = pile({ fan: 22, maxHeight: 400, cards: Array(5).fill(up) });
    expect(effectiveFan(p)).toBe(22);
  });
  test("compresses when the column would overflow", () => {
    const cards = Array(20).fill(up);
    const p = pile({ fan: 22, maxHeight: 300, cards });
    expect(effectiveFan(p)).toBeCloseTo((300 - CARD_H) / 19);
  });
  test("never compresses below 4px", () => {
    const p = pile({ fan: 22, maxHeight: CARD_H + 10, cards: Array(50).fill(up) });
    expect(effectiveFan(p)).toBe(4);
  });
  test("no maxHeight / single card / zero fan pass through", () => {
    expect(effectiveFan(pile({ fan: 22, cards: Array(30).fill(up) }))).toBe(22);
    expect(effectiveFan(pile({ fan: 22, maxHeight: 100, cards: [up] }))).toBe(22);
    expect(effectiveFan(pile({ fan: 0, maxHeight: 100, cards: Array(9).fill(up) }))).toBe(0);
  });
});

describe("slot/footprint rects", () => {
  test("nextSlotRect is one card at the next slot", () => {
    const p = pile({ x: 10, y: 20, fan: 22, cards: [up, up] });
    expect(nextSlotRect(p)).toEqual({
      left: 10,
      top: 20 + 44,
      right: 10 + CARD_W,
      bottom: 20 + 44 + CARD_H,
    });
  });
  test("empty pile footprint = next slot", () => {
    const p = pile({ x: 5, y: 6 });
    expect(pileFootprintRect(p)).toEqual(nextSlotRect(p));
  });
  test("fanned column footprint spans through the last card", () => {
    const p = pile({ x: 0, y: 0, fan: 22, cards: [up, up, up] });
    expect(pileFootprintRect(p)).toEqual({
      left: 0,
      top: 0,
      right: CARD_W,
      bottom: 2 * 22 + CARD_H,
    });
  });
});

describe("pyramidSlotPos (issue #873 — the pyramid is centered, not clipped)", () => {
  // Pyramid solitaire's real board: MIN_W 560 of content plus the CardTable's
  // own padding on both sides (cards are positioned against the padding box),
  // a one-card-plus-6px horizontal step, and a 7-row triangle.
  const ROWS = 7;
  const PYRAMID: PyramidLayout = {
    clientW: 560 + 2 * BOARD_PAD,
    spacingX: CARD_W + 6,
    spacingY: Math.floor(CARD_H * 0.36),
    top: 30,
  };
  const slots = (layout: PyramidLayout, rows: number) =>
    Array.from({ length: rows }, (_, r) =>
      Array.from({ length: r + 1 }, (_, c) => pyramidSlotPos(layout, r, c)),
    );

  test("every slot lands inside the board — the bottom row is no longer at x = -102", () => {
    const rows = slots(PYRAMID, ROWS);
    expect(rows[ROWS - 1][0].x).toBe(66); // was -102 before the fix
    for (const row of rows) {
      for (const { x } of row) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(PYRAMID.clientW - CARD_W);
      }
    }
  });

  test("every row is centered on the board — equal margins left and right", () => {
    for (const row of slots(PYRAMID, ROWS)) {
      const left = row[0].x;
      const right = PYRAMID.clientW - (row[row.length - 1].x + CARD_W);
      expect(left).toBeCloseTo(right);
    }
  });

  test("the apex sits over the middle of the bottom row", () => {
    const apex = pyramidSlotPos(PYRAMID, 0, 0);
    const bottomMid = pyramidSlotPos(PYRAMID, ROWS - 1, (ROWS - 1) / 2);
    expect(apex.x).toBeCloseTo(bottomMid.x);
    expect(apex.x).toBeCloseTo((PYRAMID.clientW - CARD_W) / 2);
  });

  test("each card straddles the two it covers, one step apart along a row", () => {
    const step = PYRAMID.spacingX;
    expect(pyramidSlotPos(PYRAMID, 3, 1).x - pyramidSlotPos(PYRAMID, 3, 0).x).toBe(step);
    // (row+1, col) and (row+1, col+1) are the two cards (row, col) rests on
    expect(pyramidSlotPos(PYRAMID, 4, 2).x).toBe(pyramidSlotPos(PYRAMID, 3, 2).x - step / 2);
    expect(pyramidSlotPos(PYRAMID, 4, 3).x).toBe(pyramidSlotPos(PYRAMID, 3, 2).x + step / 2);
  });

  test("rows step down by spacingY from the top", () => {
    expect(pyramidSlotPos(PYRAMID, 0, 0).y).toBe(PYRAMID.top);
    expect(pyramidSlotPos(PYRAMID, 6, 3).y).toBe(PYRAMID.top + 6 * PYRAMID.spacingY);
  });

  test("centering holds for any board width, step, and row count", () => {
    for (const clientW of [400, 588, 1000]) {
      for (const rows of [1, 4, 9]) {
        const layout: PyramidLayout = { clientW, spacingX: 70, spacingY: 30, top: 0 };
        const row = slots(layout, rows)[rows - 1];
        const left = row[0].x;
        const right = clientW - (row[row.length - 1].x + CARD_W);
        expect(left).toBeCloseTo(right);
      }
    }
  });
});

describe("pickHitPile", () => {
  const stock = { ...pile({ x: 0, y: 0 }), id: "stock" };
  const tab = { ...pile({ x: 100, y: 0, fan: 22, cards: [up, up] }), id: "tab" };
  test("misses everything far away", () => {
    expect(pickHitPile([stock, tab], 500, 500)).toBeNull();
  });
  test("hits within the 12px margin", () => {
    expect(pickHitPile([stock, tab], -10, -10)?.id).toBe("stock");
    expect(pickHitPile([stock, tab], -13, 0)).toBeNull();
  });
  test("prefers the closest footprint center when overlapping", () => {
    const a = { ...pile({ x: 0, y: 0 }), id: "a" };
    const b = { ...pile({ x: 40, y: 0 }), id: "b" };
    expect(pickHitPile([a, b], 35, 40)?.id).toBe("a");
    expect(pickHitPile([a, b], 66, 40)?.id).toBe("b");
  });
});
