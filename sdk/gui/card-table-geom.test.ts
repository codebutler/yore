// Unit tests for the CardTable geometry half — the slot/fan/footprint math the
// four solitaire variants and Hearts position every card with. The values
// asserted here are the pre-widget js/card-engine/pile.ts + dnd.ts behavior
// (Spider's maxHeight compression, Klondike's face-down fan, dnd's 12px drop
// margin), pinned so the widget port can't drift them.

import { describe, expect, test } from "bun:test";
import {
  CARD_H,
  CARD_W,
  DOWN_FAN,
  effectiveFan,
  isRedSuit,
  nextSlotRect,
  pickHitPile,
  pileFootprintRect,
  pileSlotPos,
  rankLabel,
  type GeomPile,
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
