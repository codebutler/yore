// Pyramid Solitaire.
//
// Layout: 7-row pyramid (28 cards) + stock + waste below.
//
// Rules:
//   - Pairs summing to 13 remove together: A(1)+Q(12), 2+J(11), 3+10,
//     4+9, 5+8, 6+7. K (13) removes alone.
//   - Only "uncovered" cards (no children on top) are selectable.
//   - 24 stock cards deal one at a time to waste; waste top is matchable.
//   - Win: clear pyramid (24 stock cards may remain).
//   - Lose: no legal pairs and stock exhausted.
//
// DOM-free rule module (#627 Phase 4): the game keeps a pure model (the slot
// grid + stock + waste arrays) and mirrors it onto the CardTable through one
// sync() pass — each pyramid slot is its own single-card pile ("P{r}-{c}",
// z-banded by row so lower rows paint over the ones they cover), stock/waste
// sit below in the z 50 band. Positions are computed from the game's own
// MIN_W + the board's fixed padding, so the old "wait two rAFs for
// getBoundingClientRect to settle" dance is gone — the board is fixed-size
// and the centering is deterministic.

import { BOARD_PAD, CARD_H, CARD_W, pyramidSlotPos } from "../../../sdk/gui/card-table.ts";
import { makeDeck, shuffle } from "../../../sdk/lib/cards/deck.ts";
import { play as sfx } from "../../../sdk/lib/cards/sfx.ts";
import type { CardId, CardSpec, CardTable, GameCtx, GameHandle, PileSpec, Suit } from "./types.ts";

const ROWS = 7;
const SPACING_X = CARD_W + 6;
const SPACING_Y = Math.floor(CARD_H * 0.36);
// The triangle's own footprint: the bottom row is ROWS cards wide, i.e.
// ROWS - 1 steps plus one card — the old `ROWS * SPACING_X` counted a
// trailing gap that isn't there (MIN_W's 560 floor wins either way).
const PYR_W = (ROWS - 1) * SPACING_X + CARD_W;
const PYR_TOP = 30;
const PYR_H = ROWS * SPACING_Y + CARD_H;

export const MIN_W = Math.max(560, PYR_W + 40);
export const MIN_H = PYR_H + CARD_H + 60;

export const id = "pyramid";
export const label = "Pyramid";

// The board's client width (content + padding) — what the classic code read
// back from `boardEl.clientWidth`; the board is fixed at MIN_W so it's a
// constant.
const CLIENT_W = MIN_W + 2 * BOARD_PAD;

type Card = CardSpec;
type Slot = Card | null;

interface CardBase {
  id: CardId;
  suit: Suit;
  rank: number;
}

interface PyramidSnapshot {
  slots: (CardBase | null)[][];
  stock: CardBase[];
  waste: CardBase[];
}
function isPyramidSaved(x: unknown): x is PyramidSnapshot {
  return typeof x === "object" && x !== null && "slots" in x;
}

type PyrRef = { kind: "pyr"; row: number; col: number; card: Card } | { kind: "waste"; card: Card };

// The triangle, centered on the board by the shared, bun-tested helper
// (sdk/gui/internal/card-table-geom.ts). What this replaced derived a single `startX`
// from the widest row and then applied the per-row half-step shift on top of
// it, so every row below the apex marched left and row 6 started at x = -102,
// clipped off the board — issue #873.
const PYR_LAYOUT = {
  clientW: CLIENT_W,
  spacingX: SPACING_X,
  spacingY: SPACING_Y,
  top: PYR_TOP,
};

function slotPos(row: number, col: number): { x: number; y: number } {
  return pyramidSlotPos(PYR_LAYOUT, row, col);
}

const slotPileId = (row: number, col: number): string => `P${row}-${col}`;

export function mount(table: CardTable, ctx: GameCtx): GameHandle {
  // 2D array slots[row][col]; each entry is a card or null
  let slots: Slot[][] = [];
  let stock: Card[] = []; // top of stack at end
  let waste: Card[] = []; // top of stack at end
  let selectedId: CardId | null = null;
  let won = false;
  let lost = false;

  function build(): void {
    slots = [];
    for (let r = 0; r < ROWS; r++) slots.push(Array.from<Slot>({ length: r + 1 }).fill(null));
    stock = [];
    waste = [];
    selectedId = null;

    const specs: PileSpec[] = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const { x, y } = slotPos(r, c);
        specs.push({
          id: slotPileId(r, c),
          type: "pyramid",
          x,
          y,
          zBase: 100 + r * 10 + c,
        });
      }
    }
    const bottomY = PYR_H + 30;
    specs.push({
      id: "stock",
      type: "stock",
      x: CLIENT_W / 2 - SPACING_X,
      y: bottomY,
      zBase: 50,
      labelIcon: "px-reload",
    });
    specs.push({ id: "waste", type: "waste", x: CLIENT_W / 2 + 6, y: bottomY, zBase: 50 });
    table.setPiles(specs);
  }

  function isUncovered(row: number, col: number): boolean {
    const r = slots[row];
    if (row === ROWS - 1) return r[col] != null;
    if (!r[col]) return false;
    const nextRow = slots[row + 1];
    const left = nextRow[col];
    const right = nextRow[col + 1];
    return !left && !right;
  }

  // Mirror the whole model onto the table: pile contents, face state, and the
  // covered/selected presentation classes (the classic relayoutAll).
  function sync(): void {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = slots[r][c];
        void table.place(slotPileId(r, c), card ? [{ ...card, faceUp: true }] : []);
        if (card) {
          table.setCardState(card.id, "covered", !isUncovered(r, c));
          table.setCardState(card.id, "selected", card.id === selectedId);
        }
      }
    }
    void table.place(
      "stock",
      stock.map((c) => ({ ...c, faceUp: false })),
    );
    for (const c of stock) {
      table.setCardState(c.id, "covered", false);
      table.setCardState(c.id, "selected", false);
    }
    void table.place(
      "waste",
      waste.map((c) => ({ ...c, faceUp: true })),
    );
    for (const c of waste) {
      table.setCardState(c.id, "covered", false);
      table.setCardState(c.id, "selected", c.id === selectedId);
    }
    updateStatus();
  }

  let cancelDeal: (() => void) | null = null;
  function deal(): void {
    won = false;
    lost = false;
    selectedId = null;
    if (cancelDeal) cancelDeal();
    const deck = shuffle(makeDeck(0));
    const dealOrder: CardId[] = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = deck.pop() as Card;
        card.faceUp = true;
        slots[r][c] = card;
        dealOrder.push(card.id);
      }
    }
    while (deck.length) {
      const card = deck.pop() as Card;
      card.faceUp = false;
      stock.push(card);
    }
    sync();
    sfx("deal");
    void table.dealAnimate("stock", dealOrder);
    cancelDeal = () => table.cancelDeal();
    ctx.history.clear();
  }

  function pyramidEmpty(): boolean {
    for (let r = 0; r < ROWS; r++) for (let c = 0; c <= r; c++) if (slots[r][c]) return false;
    return true;
  }

  function findById(cardId: CardId): PyrRef | null {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = slots[r][c];
        if (card && card.id === cardId) return { kind: "pyr", row: r, col: c, card };
      }
    }
    const top = waste[waste.length - 1];
    if (waste.length && top && top.id === cardId) {
      return { kind: "waste", card: top };
    }
    return null;
  }

  function removeRef(ref: PyrRef): void {
    if (ref.kind === "pyr") slots[ref.row][ref.col] = null;
    else if (ref.kind === "waste") waste.pop();
    table.removeCards([ref.card.id], { fade: true });
  }

  function isSelectable(ref: PyrRef): boolean {
    if (ref.kind === "waste") return true;
    return isUncovered(ref.row, ref.col);
  }

  function snapshot(): PyramidSnapshot {
    return {
      slots: slots.map((row) =>
        row.map((c) => (c ? { id: c.id, suit: c.suit, rank: c.rank } : null)),
      ),
      stock: stock.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank })),
      waste: waste.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank })),
    };
  }

  function restore(snap: PyramidSnapshot): void {
    slots = snap.slots.map((row) =>
      row.map((c) => (c ? { id: c.id, suit: c.suit, rank: c.rank, faceUp: true } : null)),
    );
    stock = snap.stock.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: false }));
    waste = snap.waste.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: true }));
    selectedId = null;
    sync();
  }

  function pushUndo(): void {
    ctx.history.commit(snapshot());
  }
  function afterMove(): void {
    ctx.markDirty?.();
    checkEnd();
  }

  function tryPair(refA: PyrRef, refB: PyrRef): boolean {
    const sum = refA.card.rank + refB.card.rank;
    if (sum !== 13) return false;
    if (refA.card.rank === 13 || refB.card.rank === 13) return false;
    pushUndo();
    removeRef(refA);
    removeRef(refB);
    selectedId = null;
    sfx("place");
    sync();
    afterMove();
    return true;
  }

  function removeKing(ref: PyrRef): boolean {
    if (ref.card.rank !== 13) return false;
    pushUndo();
    removeRef(ref);
    selectedId = null;
    sfx("place");
    sync();
    afterMove();
    return true;
  }

  function onCardClick(cardId: CardId): void {
    const ref = findById(cardId);
    if (!ref) return;
    if (!isSelectable(ref)) return;
    if (ref.card.rank === 13) {
      removeKing(ref);
      return;
    }
    if (selectedId === null) {
      selectedId = cardId;
      sync();
      return;
    }
    if (selectedId === cardId) {
      selectedId = null;
      sync();
      return;
    }
    const refA = findById(selectedId);
    if (!refA || !isSelectable(refA)) {
      selectedId = cardId;
      sync();
      return;
    }
    if (!tryPair(refA, ref)) {
      // Invalid pair — select the new card instead
      selectedId = cardId;
      sfx("invalid");
      sync();
    }
  }

  function onStockClick(): void {
    if (stock.length === 0) {
      sfx("invalid");
      return;
    }
    pushUndo();
    const c = stock.pop() as Card;
    c.faceUp = true;
    waste.push(c);
    sfx("flip");
    sync();
    afterMove();
  }

  function hasLegalMove(): boolean {
    // Collect selectable cards
    const refs: PyrRef[] = [];
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c <= r; c++) {
        const card = slots[r][c];
        if (card && isUncovered(r, c)) refs.push({ kind: "pyr", row: r, col: c, card });
      }
    const top = waste[waste.length - 1];
    if (waste.length && top) refs.push({ kind: "waste", card: top });
    // King = always a move
    if (refs.some((ref) => ref.card.rank === 13)) return true;
    // Any pair?
    for (let i = 0; i < refs.length; i++) {
      for (let j = i + 1; j < refs.length; j++) {
        if (refs[i].card.rank + refs[j].card.rank === 13) return true;
      }
    }
    return false;
  }

  function checkEnd(): void {
    if (pyramidEmpty()) {
      won = true;
      sfx("win");
      ctx.onWin?.();
      void table.winWaterfall(table.allCards());
      return;
    }
    if (stock.length === 0 && !hasLegalMove()) {
      lost = true;
      sfx("invalid");
      ctx.onLose?.();
      updateStatus();
    }
  }

  function updateStatus(): void {
    if (won) table.setStatus("You win!");
    else if (lost) table.setStatus("No legal moves — deal again?");
    else table.setStatus("");
  }

  function newGame(): void {
    won = false;
    lost = false;
    build();
    deal();
    sfx("deal");
    ctx.markDirty?.();
  }

  function undo(): boolean {
    const snap = ctx.history.undo();
    if (!snap) return false;
    restore(snap as PyramidSnapshot);
    won = false;
    lost = false;
    ctx.markDirty?.();
    return true;
  }

  table.reset();
  build();
  if (isPyramidSaved(ctx.restore)) {
    restore(ctx.restore);
  } else {
    deal();
  }

  table
    .onCardPress((t) => {
      if (t.pile === "stock") {
        onStockClick();
        return;
      }
      onCardClick(t.card);
    })
    .onPileTap((pid) => {
      if (pid === "stock") onStockClick();
    })
    .onSound(sfx);

  return {
    id,
    label,
    unmount(): void {
      if (cancelDeal) cancelDeal();
    },
    newGame,
    undo,
    serialize(): PyramidSnapshot {
      return snapshot();
    },
    canUndo(): boolean {
      return ctx.history.canUndo();
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
