// Core card model. A card is a plain object so it serializes trivially
// for undo + savegame; rendering is the CardTable widget's job
// (sdk/gui/card-table.ts).
//
//   { id, suit, rank, faceUp }
//
// suit: '♠' | '♥' | '♦' | '♣'
// rank: 1..13 (1 = Ace, 11 = J, 12 = Q, 13 = K)
// id:   stable string, "spade-1-0" etc — survives across undo so the widget
//       can target the same rendered card when state is restored.
//
// The suit/rank vocabulary itself (Suit/CardSpec types, SUITS, rank labels,
// red-suit test) lives in sdk/gui/internal/card-table-geom.ts — the pure half of the
// widget — and is re-exported here so game logic keeps one import site for
// "deck things".

import {
  RANK_LABELS,
  RED_SUITS,
  SUIT_NAMES,
  SUITS,
  type CardSpec as Card,
  type Suit,
} from "../../sdk/gui/internal/card-table-geom.ts";

export { RANK_LABELS, RED_SUITS, SUIT_NAMES, SUITS };
export type { Card, Suit };

export const RANKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

export function isRed(card: { suit: Suit }): boolean {
  return RED_SUITS.has(card.suit);
}
export function isBlack(card: { suit: Suit }): boolean {
  return !isRed(card);
}
export function rankLabel(r: string | number): string {
  return RANK_LABELS[Number(r)] || String(r);
}
export function cardLabel(c: { rank: number | string; suit: string }): string {
  return rankLabel(c.rank) + c.suit;
}

export function makeCard(suit: Suit, rank: number, deckIdx = 0, faceUp = false): Card {
  return {
    id: `${SUIT_NAMES[suit]}-${rank}-${deckIdx}`,
    suit,
    rank,
    faceUp,
  };
}

// One full 52-card deck. deckIdx tags this deck so multi-deck games
// (Spider) can keep card ids unique. suits: optional restriction for
// Spider 1/2-suit (the missing suits are still drawn but as the chosen
// suit, preserving 104 cards).
export function makeDeck(deckIdx = 0, suits: Suit[] = SUITS): Card[] {
  const out: Card[] = [];
  for (let r = 1; r <= 13; r++) {
    for (let s = 0; s < 4; s++) {
      const suit = suits[s % suits.length];
      out.push(makeCard(suit, r, deckIdx * 4 + s));
    }
  }
  return out;
}

// Mulberry32 PRNG — small, deterministic, gives a "seeded shuffle" if we
// ever want repeatable deals (debugging, daily challenges). Plain Math.random
// is fine for normal play; pass an explicit seed for reproducibility.
function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(arr: T[], seed: number | null = null): T[] {
  const rng = seed === null ? Math.random : mulberry32(seed);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Convenience: build N decks worth of cards in one go.
export function makeDecks(count = 1, suits: Suit[] = SUITS): Card[] {
  const out: Card[] = [];
  for (let d = 0; d < count; d++) out.push(...makeDeck(d, suits));
  return out;
}
