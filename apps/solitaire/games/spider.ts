// Spider Solitaire — 1, 2, or 4 suit modes.
//
// Layout:
//   Row 1 (y=0):                                  [STOCK ×5 thick]
//   Row 2 (y=tab):  T0  T1  T2 ... T9    (fanned down)
//
// Rules:
//   - Two decks (104 cards). 54 cards dealt: cols 0–3 get 6 cards
//     (5 face-down + 1 face-up), cols 4–9 get 5 cards (4 down + 1 up).
//   - Remaining 50 cards in stock — 5 "rounds" of 10. Each stock click
//     deals one face-up card onto every column. No deal if any column
//     is empty (standard Microsoft rule).
//   - Tableau builds down by rank (any suit). Move a run only if it's
//     all one suit.
//   - When K→A of a single suit forms at the bottom of a column, the
//     13 cards are removed automatically.
//   - Win: all 8 suit runs removed.
//   - Empty column accepts any card / valid run.
//
// DOM-free rule module (#627 Phase 4) over the CardTable widget — see
// klondike.ts for the pattern. The tall columns ride PileSpec.maxHeight
// (the widget compresses the fan to fit the board).

import { CARD_H, CARD_W } from "../../../sdk/gui/card-table.ts";
import { makeDecks, shuffle, SUITS } from "../../../sdk/lib/cards/deck.ts";
import { getMeta, setMeta } from "../../../sdk/lib/cards/persist.ts";
import { play as sfx } from "../../../sdk/lib/cards/sfx.ts";
import type {
  CardId,
  CardSnap,
  CardSpec,
  CardTable,
  CardTap,
  GameCtx,
  GameHandle,
  PileId,
  Suit,
} from "./types.ts";

const GAP = 12;
const STEP = CARD_W + GAP;
const NCOLS = 10;
export const MIN_W = NCOLS * CARD_W + (NCOLS - 1) * GAP;
// Board height: top row + decent room for tableau fans. The piles also
// get a maxHeight set below so very long columns compress their fan
// rather than overflow the board.
export const MIN_H = CARD_H + 24 + 14 * 22 + CARD_H;
const TABLEAU_MAX_H = MIN_H - (CARD_H + 24) - 8;
const TOP_Y = 0;
const TABLEAU_Y = CARD_H + 24;

export const id = "spider";
export const label = "Spider";

// snapshot() returns `completed` flattened alongside the per-pile card
// arrays (not nested), so the type has to allow both value shapes on the
// same index signature.
interface SpiderSnapshot {
  completed?: number;
  [pileId: string]: CardSnap[] | number | undefined;
}
interface SpiderSaved {
  piles?: SpiderSnapshot;
}
function isSpiderSaved(x: unknown): x is SpiderSaved {
  return typeof x === "object" && x !== null && "piles" in x;
}

export function mount(table: CardTable, ctx: GameCtx): GameHandle {
  let won = false;
  let completed = 0;
  let suits: number = getMeta().spiderSuits || 1;

  function suitsFor(level: number): Suit[] {
    if (level === 1) return ["♠"];
    if (level === 2) return ["♠", "♥"];
    return SUITS;
  }

  function build(): void {
    table.setPiles([
      {
        id: "stock",
        type: "stock",
        x: (NCOLS - 1) * STEP,
        y: TOP_Y,
        labelIcon: "px-reload",
      },
      { id: "done", type: "foundation", x: 0, y: TOP_Y, labelIcon: "px-check" },
      ...Array.from({ length: NCOLS }, (_, i) => ({
        id: "T" + i,
        type: "tableau" as const,
        x: i * STEP,
        y: TABLEAU_Y,
        maxHeight: TABLEAU_MAX_H,
      })),
    ]);
  }

  let cancelDeal: (() => void) | null = null;
  function deal(): void {
    won = false;
    completed = 0;
    if (cancelDeal) cancelDeal();
    const deck = shuffle([...makeDecks(2, suitsFor(suits))]);
    let idx = 0;
    const cols: CardSpec[][] = Array.from({ length: NCOLS }, () => []);
    const dealOrder: CardId[] = [];
    for (let col = 0; col < NCOLS; col++) {
      const n = col < 4 ? 6 : 5;
      for (let i = 0; i < n; i++) {
        const card = deck[idx++];
        card.faceUp = i === n - 1;
        cols[col].push(card);
        dealOrder.push(card.id);
      }
    }
    const stockCards = deck.slice(idx).map((c) => ({ ...c, faceUp: false }));
    for (let col = 0; col < NCOLS; col++) void table.place("T" + col, cols[col]);
    void table.place("stock", stockCards);
    sfx("deal");
    // Spider has 54 cards to deal; speed up the stagger a touch.
    void table.dealAnimate("stock", dealOrder, 25);
    cancelDeal = () => table.cancelDeal();
    ctx.history.clear();
  }

  function snapshot(): SpiderSnapshot {
    return { completed, ...table.pileSnapshot() };
  }

  function restore(snap: SpiderSnapshot): void {
    completed = snap.completed || 0;
    for (const [pileId, list] of Object.entries(snap)) {
      if (!Array.isArray(list)) continue;
      void table.place(pileId, list);
    }
  }

  function pushUndo(): void {
    ctx.history.commit(snapshot());
  }
  function afterMove(): void {
    ctx.markDirty?.();
    checkCompletedRuns();
    checkWin();
  }

  function checkCompletedRuns(): void {
    for (let i = 0; i < NCOLS; i++) {
      const cards = table.cardsIn("T" + i);
      if (cards.length < 13) continue;
      const tail = cards.slice(-13);
      const suit = tail[0].suit;
      let ok = true;
      for (let j = 0; j < 13; j++) {
        const c = tail[j];
        if (!c.faceUp || c.suit !== suit || c.rank !== 13 - j) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      // Remove the run from this column entirely.
      table.removeCards(tail.map((c) => c.id));
      completed++;
      // Flip the new top of the column if face-down
      const top = table.topCardOf("T" + i);
      if (top && !top.faceUp) void table.flip(top.id, true);
      sfx("win");
      ctx.markDirty?.();
    }
  }

  function isWin(): boolean {
    return completed === 8;
  }

  function checkWin(): void {
    if (won || !isWin()) return;
    won = true;
    sfx("win");
    ctx.onWin?.();
  }

  function canPlaceOnTableau(card: CardSpec, tpile: PileId): boolean {
    const top = table.topCardOf(tpile);
    if (!top) return true;
    if (!top.faceUp) return false;
    // Spider: build down by rank regardless of suit.
    return top.rank === card.rank + 1;
  }

  function isSameSuitRun(cards: CardSpec[]): boolean {
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1],
        b = cards[i];
      if (a.suit !== b.suit) return false;
      if (a.rank !== b.rank + 1) return false;
    }
    return true;
  }

  function canDrag(t: CardTap): CardId[] | null {
    if (!t.pile.startsWith("T")) return null;
    const cards = table.cardsIn(t.pile);
    const card = cards[t.index];
    if (!card || !card.faceUp) return null;
    const tail = cards.slice(t.index);
    if (!tail.every((c) => c.faceUp)) return null;
    if (!isSameSuitRun(tail)) return null;
    return tail.map((c) => c.id);
  }

  function canDrop(picks: CardId[], _from: PileId, to: PileId): boolean {
    if (!to.startsWith("T")) return false;
    const first = table.card(picks[0]);
    if (!first) return false;
    return canPlaceOnTableau(first, to);
  }

  function commitMove(picks: CardId[], from: PileId, to: PileId): void {
    pushUndo();
    const motion = table.moveCards(picks, to);
    void motion.then(() => {
      if (from.startsWith("T")) {
        const top = table.topCardOf(from);
        if (top && !top.faceUp) void table.flip(top.id, true);
      }
    });
    afterMove();
  }

  function onStockClick(): void {
    if (table.cardsIn("stock").length === 0) return;
    // Disallow dealing if any column is empty
    for (let i = 0; i < NCOLS; i++) {
      if (table.cardsIn("T" + i).length === 0) {
        sfx("invalid");
        return;
      }
    }
    pushUndo();
    for (let i = 0; i < NCOLS; i++) {
      const top = table.topCardOf("stock");
      if (!top) break;
      void table.flip(top.id, true, { animate: false });
      void table.moveCards([top.id], "T" + i);
    }
    sfx("deal");
    afterMove();
  }

  function onTap(t: CardTap): void {
    if (t.pile === "stock") onStockClick();
  }

  function undo(): boolean {
    const snap = ctx.history.undo();
    if (!snap) return false;
    restore(snap as SpiderSnapshot);
    won = false;
    ctx.markDirty?.();
    return true;
  }

  function newGame(): void {
    won = false;
    build();
    deal();
    sfx("deal");
    ctx.markDirty?.();
  }

  function setDifficulty(level: number): void {
    if (![1, 2, 4].includes(level)) return;
    suits = level;
    setMeta({ spiderSuits: level });
    newGame();
  }

  table.reset();
  build();
  if (isSpiderSaved(ctx.restore) && ctx.restore.piles) {
    for (const [pileId, list] of Object.entries(ctx.restore.piles)) {
      if (!Array.isArray(list)) continue;
      void table.place(pileId, list);
    }
    completed = 0; // `restore.completed` lives on `ctx.restore.piles.completed`, not
    // here — mirrors the pre-port code exactly (this branch never read it either).
  } else {
    deal();
  }

  table
    // The rules answer the table: which cards a press lifts, whether a drop
    // stands (a refused one snaps back).
    .onDragRequest((tap) => table.dragCards(canDrag(tap) ?? []))
    .onMove((m) =>
      canDrop(m.cards, m.from, m.to) ? commitMove(m.cards, m.from, m.to) : table.rejectMove(),
    )
    .onTap(onTap)
    .onDoubleTap(onTap)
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
    serialize(): { piles: SpiderSnapshot } {
      return { piles: snapshot() };
    },
    canUndo(): boolean {
      return ctx.history.canUndo();
    },
    setDifficulty,
    getDifficulty(): number {
      return suits;
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
