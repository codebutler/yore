// card-table-geom.ts — the pure geometry + vocabulary half of the CardTable
// widget (#627 Phase 4, issue #864): card/pile types, face constants, slot/fan
// math (incl. Pyramid's centered triangle), and drop hit-testing. Browser-free
// and bun-tested (card-table-geom
// .test.ts) — the widget (card-table.ts) layers a retained scene on top; the card apps and
// sdk/lib/cards's pure half (deck/persist) import their vocabulary from here.
// The math is the former sdk/lib/cards/pile.ts + dnd.ts geometry, verbatim:
// Spider's maxHeight fan compression and Klondike's face-down fan live here.

export type Suit = "♠" | "♥" | "♦" | "♣";
export type CardId = string;
export type PileId = string;

/** One card, as pure data — the shared model AND serialization shape (games'
 *  saved-state snapshots are `Record<PileId, CardSpec[]>`, unchanged from the
 *  pre-widget format). `id` is stable ("spade-1-0") so undo/restore can target
 *  the same rendered card across state swaps. rank: 1..13 (A, …, J, Q, K). */
export interface CardSpec {
  /** The card's stable id. */
  id: CardId;
  /** Its suit: ♠ ♥ ♦ or ♣. */
  suit: Suit;
  /** Its rank, 1 (ace) to 13 (king). */
  rank: number;
  /** Whether its face shows. */
  faceUp: boolean;
}

// The union covers every pile role across the card games — solitaire's board
// piles plus Hearts' hand/trick and Pyramid's slot grid.
export type PileType =
  | "stock"
  | "waste"
  | "tableau"
  | "foundation"
  | "cell"
  | "pyramid"
  | "hand"
  | "trick";

/** A pile's layout declaration, in board coordinates. `fan`/`fanX` default per
 *  type (DEFAULT_FAN); `maxHeight` compresses a tall fan to fit (Spider);
 *  `zBase` is the z-index of the pile's card at index 0 (default 100 —
 *  Pyramid's row-stacked slots and Hearts' over-the-hands trick spots need
 *  their own bands). `label`/`labelIcon` render inside the empty-pile frame. */
export interface PileSpec {
  /** The pile's id. */
  id: PileId;
  /** What the pile is; it sets how its cards fan. */
  type: PileType;
  /** Its left edge on the board. */
  x: number;
  /** Its top edge on the board. */
  y: number;
  /** How far each card sits below the one under it. */
  fan?: number;
  /** How far each card sits right of the one under it. */
  fanX?: number;
  /** The tallest the fan may grow before it compresses. */
  maxHeight?: number;
  /** The stacking order of its bottom card. */
  zBase?: number;
  /** Text inside the empty pile's frame. */
  label?: string;
  /** An icon inside the empty pile's frame. */
  labelIcon?: string;
}

/** A committed drag-drop between piles, as the value event the widget emits. */
export interface CardMove {
  /** The cards dropped, bottom first. */
  cards: CardId[];
  /** The pile they came from. */
  from: PileId;
  /** The pile they were dropped on. */
  to: PileId;
}

/** A pointer landing on a card — the value shape `canDrag`/`onTap`/`onPress`
 *  receive. `index` is the card's position in its pile at press time. */
export interface CardTap {
  /** The card pressed. */
  card: CardId;
  /** The pile it is on. */
  pile: PileId;
  /** Its place in that pile, bottom first. */
  index: number;
}

// ── face constants ──────────────────────────────────────────────────────

/** Where a card sits on the board, in pixels. */
export interface CardSlotPos {
  /** Its left edge. */
  readonly x: number;
  /** Its top edge. */
  readonly y: number;
}

/** A card's width, in pixels. */
export const CARD_W = 60;
/** A card's height, in pixels. */
export const CARD_H = 84;
/** The board's own padding (the classic `.solitaire-board { padding: 14px }`),
 *  exported so a game centering on the board's client width (Pyramid) can
 *  compute it deterministically instead of reading layout. */
export const BOARD_PAD = 14;

export const SUITS: Suit[] = ["♠", "♥", "♦", "♣"];
export const SUIT_NAMES: Record<Suit, string> = {
  "♠": "spade",
  "♥": "heart",
  "♦": "diamond",
  "♣": "club",
};
export const RED_SUITS: ReadonlySet<Suit> = new Set<Suit>(["♥", "♦"]);
export const RANK_LABELS: Record<number, string> = { 1: "A", 11: "J", 12: "Q", 13: "K" };

export function isRedSuit(suit: Suit): boolean {
  return RED_SUITS.has(suit);
}
export function rankLabel(r: string | number): string {
  return RANK_LABELS[Number(r)] || String(r);
}

// ── fan / slot math ─────────────────────────────────────────────────────

export const DEFAULT_FAN: Record<string, number> = {
  stock: 0,
  waste: 0,
  tableau: 22,
  foundation: 0,
  cell: 0,
  pyramid: 0,
  hand: 18,
  trick: 0,
};
// Reduced fan for face-down cards (Klondike piles dealt face-down) so a
// 7-card column doesn't take up the whole window.
export const DOWN_FAN = 8;

/** The geometry-relevant slice of a pile — the widget's internal pile record
 *  satisfies this structurally, and the tests build bare literals. */
export interface GeomPile {
  x: number;
  y: number;
  fan: number;
  fanX: number;
  maxHeight?: number;
  cards: readonly { faceUp: boolean }[];
}

// Effective fan for a pile. When pile.maxHeight is set (Spider's tall tableau
// columns), we compress the fan so the column still fits in the board.
// Otherwise the natural pile.fan applies.
export function effectiveFan(pile: GeomPile): number {
  if (!pile.maxHeight || pile.cards.length <= 1 || pile.fan <= 0) return pile.fan;
  const natural = (pile.cards.length - 1) * pile.fan + CARD_H;
  if (natural <= pile.maxHeight) return pile.fan;
  return Math.max(4, (pile.maxHeight - CARD_H) / (pile.cards.length - 1));
}

/** The (x,y) where a card at `index` in this pile sits on the board — cards
 *  before it contribute the full fan when face-up, DOWN_FAN when face-down. */
export function pileSlotPos(pile: GeomPile, index: number): { x: number; y: number } {
  let dy = 0,
    dx = 0;
  if (pile.fan !== 0 || pile.fanX !== 0) {
    const fan = effectiveFan(pile);
    for (let i = 0; i < index; i++) {
      const c = pile.cards[i];
      const up = c ? c.faceUp : true;
      dy += up ? fan : Math.min(fan, DOWN_FAN);
      dx += pile.fanX;
    }
  }
  return { x: pile.x + dx, y: pile.y + dy };
}

// ── pyramid slot math ───────────────────────────────────────────────────

/** A pyramid board's parameters, in board coordinates. `clientW` is the
 *  board's FULL client width (content + padding — cards are absolutely
 *  positioned against the padding box), `top` the y of the apex row, and
 *  `spacingX`/`spacingY` the step between adjacent slots. */
export interface PyramidLayout {
  clientW: number;
  spacingX: number;
  spacingY: number;
  top: number;
}

/** Where the card at (row, col) sits in a centered card pyramid — row r holds
 *  r + 1 cards, each straddling the two it covers, so consecutive rows are
 *  offset by half a step.
 *
 *  Centering falls out of the column term: row r spans cols 0…r, whose mean is
 *  r/2, so measuring the column from r/2 puts EVERY row's midpoint on the
 *  board's center line — no row is privileged and no row can drift off an
 *  edge. (Pyramid solitaire used to derive one `startX` from the widest row
 *  and then apply the half-step shift on top of it, which centered no row at
 *  all: the apex looked plausible while each lower row marched left until the
 *  bottom one hung off the board at x = -102 — issue #873.) */
export function pyramidSlotPos(layout: PyramidLayout, row: number, col: number): CardSlotPos {
  return {
    x: (layout.clientW - CARD_W) / 2 + (col - row / 2) * layout.spacingX,
    y: layout.top + row * layout.spacingY,
  };
}

export interface SlotRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Bounding rect of where the *next* card (index = cards.length) would land. */
export function nextSlotRect(pile: GeomPile): SlotRect {
  const { x, y } = pileSlotPos(pile, pile.cards.length);
  return { left: x, top: y, right: x + CARD_W, bottom: y + CARD_H };
}

/** Bounding rect of the pile's footprint *including* any fanned cards — drop
 *  hit-testing for tableau columns uses this so dropping anywhere on a long
 *  column lands the card at the bottom. */
export function pileFootprintRect(pile: GeomPile): SlotRect {
  if (pile.cards.length === 0) return nextSlotRect(pile);
  const last = pileSlotPos(pile, pile.cards.length - 1);
  return {
    left: pile.x,
    top: pile.y,
    right: pile.x + CARD_W + Math.max(0, pile.fanX * pile.cards.length),
    bottom: last.y + CARD_H,
  };
}

/** The drop target under board-coordinate point (x,y): any pile whose
 *  footprint (± a 12px margin) contains the point, preferring the pile whose
 *  footprint center is closest. Null when the point misses every pile. */
export function pickHitPile<T extends GeomPile>(
  piles: Iterable<T>,
  x: number,
  y: number,
): T | null {
  let best: T | null = null;
  let bestDist = -1;
  for (const p of piles) {
    const r = pileFootprintRect(p);
    if (x < r.left - 12 || x > r.right + 12) continue;
    if (y < r.top - 12 || y > r.bottom + 12) continue;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const d = (cx - x) * (cx - x) + (cy - y) * (cy - y);
    if (bestDist < 0 || d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}
