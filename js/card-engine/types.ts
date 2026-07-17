// Shared card-engine domain types — the vocabulary of the deck/pile/anim/
// dnd modules, consumed by BOTH card games (Solitaire's four variants and
// Hearts). Hoisted here during the #170 conversion: the engine is the shared
// home (`js/card-engine/`), so its types must not be imported FROM an app
// (the old `pile.ts` → `apps/solitaire/games/types.ts` direction was a
// cross-app leak). Solitaire's games/types.ts re-exports these and layers
// its game-module contract on top.

export type Suit = "♠" | "♥" | "♦" | "♣";

export interface Card {
  id: string;
  suit: Suit;
  rank: number; // 1..13 (1 = Ace, 11 = J, 12 = Q, 13 = K)
  faceUp: boolean;
}

export interface CardBase {
  id: string;
  suit: Suit;
  rank: number;
}

// The union covers every pile role across the card games — solitaire's
// board piles plus Hearts' hand/trick.
export type PileType =
  | "stock"
  | "waste"
  | "tableau"
  | "foundation"
  | "cell"
  | "pyramid"
  | "hand"
  | "trick";

export interface Pile {
  id: string;
  type: PileType;
  el: HTMLElement;
  fan: number;
  fanX: number;
  cards: Card[];
  x: number;
  y: number;
  maxHeight?: number;
}

export interface PileOpts {
  id: string;
  type: PileType;
  x: number;
  y: number;
  fanX?: number;
  fan?: number;
  maxHeight?: number;
  label?: string;
  labelIcon?: string;
}
