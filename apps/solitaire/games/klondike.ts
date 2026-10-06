// Klondike Solitaire — the default Windows Solitaire deal.
//
// Layout (board coordinates):
//   Row 1 (y=0):     [STOCK] [WASTE]            [F1] [F2] [F3] [F4]
//   Row 2 (y=100):   T1   T2   T3   T4   T5   T6   T7   (fanned down)
//
// Rules:
//   - Deal 28 cards: column k has k cards, top face-up.
//   - Tableau builds down by alternating color (red on black, black on red).
//   - Foundations build up by suit, A→K.
//   - Stock click draws 3 cards face-up to waste; empty stock recycles
//     the waste back face-down.
//   - Empty tableau accepts only a King.
//
// DOM-free rule module (#627 Phase 4): the CardTable widget owns every
// element and gesture; this file supplies the deal, the legal-move
// predicates, and the responses to the widget's value events, reading state
// back through the widget's typed accessors.

import { CARD_H, CARD_W } from "../../../sdk/gui/card-table.ts";
import { isRed, makeDeck, shuffle, SUITS } from "../../../sdk/lib/cards/deck.ts";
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
} from "./types.ts";

const GAP = 16;
const STEP = CARD_W + GAP;
export const MIN_W = 7 * CARD_W + 6 * GAP;
export const MIN_H = 4 * CARD_H + 6 * GAP + 100;
const TOP_Y = 0;
const TABLEAU_Y = CARD_H + 24;

export const id = "klondike";
export const label = "Klondike";

type PileSnapshot = Record<string, CardSnap[]>;
interface KlondikeSaved {
  piles?: PileSnapshot;
}
function isKlondikeSaved(x: unknown): x is KlondikeSaved {
  return typeof x === "object" && x !== null && "piles" in x;
}

const kind = (pid: PileId): "stock" | "waste" | "foundation" | "tableau" =>
  pid === "stock"
    ? "stock"
    : pid === "waste"
      ? "waste"
      : pid.startsWith("F")
        ? "foundation"
        : "tableau";

export function mount(table: CardTable, ctx: GameCtx): GameHandle {
  let won = false;

  function build(): void {
    table.setPiles([
      { id: "stock", type: "stock", x: 0, y: TOP_Y, labelIcon: "px-reload" },
      { id: "waste", type: "waste", x: STEP, y: TOP_Y, fanX: 14 },
      ...Array.from({ length: 4 }, (_, i) => ({
        id: "F" + i,
        type: "foundation" as const,
        x: (3 + i) * STEP,
        y: TOP_Y,
        label: SUITS[i],
      })),
      ...Array.from({ length: 7 }, (_, i) => ({
        id: "T" + i,
        type: "tableau" as const,
        x: i * STEP,
        y: TABLEAU_Y,
      })),
    ]);
  }

  let cancelDeal: (() => void) | null = null;
  function deal(): void {
    won = false;
    if (cancelDeal) cancelDeal();
    const deck = shuffle(makeDeck(0));
    let idx = 0;
    const dealOrder: CardId[] = []; // animated tableau cards, in deal order
    const cols: CardSpec[][] = Array.from({ length: 7 }, () => []);
    for (let col = 0; col < 7; col++) {
      for (let row = 0; row <= col; row++) {
        const card = deck[idx++];
        card.faceUp = row === col;
        cols[col].push(card);
        dealOrder.push(card.id);
      }
    }
    const stockCards = deck.slice(idx).map((c) => ({ ...c, faceUp: false }));
    for (let col = 0; col < 7; col++) void table.place("T" + col, cols[col]);
    void table.place("stock", stockCards);
    sfx("deal");
    // Tableau cards park at the stock origin, then stagger-animate to their
    // slots (the widget owns the park + stagger).
    void table.dealAnimate("stock", dealOrder);
    cancelDeal = () => table.cancelDeal();
    ctx.history.clear();
  }

  // Push the current (pre-move) state to history. Call BEFORE mutating
  // piles so undo can pop back to where we were.
  function pushUndo(): void {
    ctx.history.commit(table.pileSnapshot());
  }

  function restore(snap: PileSnapshot): void {
    for (const [pileId, list] of Object.entries(snap)) {
      void table.place(pileId, list);
    }
  }

  function afterMove(): void {
    ctx.markDirty?.();
    checkWin();
    if (!won) maybeAutoFinish();
  }

  function isAutoFinishable(): boolean {
    if (table.cardsIn("stock").length > 0) return false;
    if (table.cardsIn("waste").length > 0) return false;
    for (let i = 0; i < 7; i++) {
      if (table.cardsIn("T" + i).some((c) => !c.faceUp)) return false;
    }
    return true;
  }

  function autoStep(): boolean {
    for (let i = 0; i < 7; i++) {
      const top = table.topCardOf("T" + i);
      if (!top) continue;
      for (let j = 0; j < 4; j++) {
        if (canPlaceOnFoundation(top, "F" + j)) {
          void table.moveCards([top.id], "F" + j);
          return true;
        }
      }
    }
    return false;
  }

  let autoTimer: ReturnType<typeof setTimeout> | null = null;
  function maybeAutoFinish(): void {
    if (autoTimer) return; // already running
    if (won) return;
    if (!isAutoFinishable()) return;
    const step = (): void => {
      autoTimer = null;
      if (!autoStep()) {
        checkWin();
        return;
      }
      autoTimer = setTimeout(step, 120);
    };
    step();
  }

  function isWin(): boolean {
    for (let i = 0; i < 4; i++) if (table.cardsIn("F" + i).length !== 13) return false;
    return true;
  }

  function checkWin(): void {
    if (won || !isWin()) return;
    won = true;
    sfx("win");
    ctx.onWin?.();
    const ids: CardId[] = [];
    for (let i = 0; i < 4; i++) {
      const f = table.cardsIn("F" + i);
      for (let j = f.length - 1; j >= 0; j--) ids.push(f[j].id);
    }
    void table.winWaterfall(ids);
  }

  function canPlaceOnFoundation(card: CardSpec, fpile: PileId): boolean {
    const top = table.topCardOf(fpile);
    if (!top) return card.rank === 1;
    return top.suit === card.suit && top.rank === card.rank - 1;
  }

  function canPlaceOnTableau(card: CardSpec, tpile: PileId): boolean {
    const top = table.topCardOf(tpile);
    if (!top) return card.rank === 13;
    if (!top.faceUp) return false;
    return isRed(card) !== isRed(top) && top.rank === card.rank + 1;
  }

  function canDrag(t: CardTap): CardId[] | null {
    const cards = table.cardsIn(t.pile);
    const card = cards[t.index];
    if (!card || !card.faceUp) return null;
    const k = kind(t.pile);
    if (k === "foundation") return [card.id];
    if (k === "waste") {
      if (t.index !== cards.length - 1) return null;
      return [card.id];
    }
    if (k === "tableau") {
      const tail = cards.slice(t.index);
      for (let i = 1; i < tail.length; i++) {
        const a = tail[i - 1],
          b = tail[i];
        if (!b.faceUp) return null;
        if (isRed(a) === isRed(b)) return null;
        if (a.rank !== b.rank + 1) return null;
      }
      return tail.map((c) => c.id);
    }
    return null;
  }

  function canDrop(picks: CardId[], _from: PileId, to: PileId): boolean {
    const first = table.card(picks[0]);
    if (!first) return false;
    const k = kind(to);
    if (k === "foundation") {
      if (picks.length !== 1) return false;
      return canPlaceOnFoundation(first, to);
    }
    if (k === "tableau") return canPlaceOnTableau(first, to);
    return false;
  }

  function commitMove(picks: CardId[], from: PileId, to: PileId): void {
    pushUndo();
    const motion = table.moveCards(picks, to);
    void motion.then(() => {
      if (kind(from) === "tableau") {
        const top = table.topCardOf(from);
        if (top && !top.faceUp) void table.flip(top.id, true);
      }
    });
    afterMove();
  }

  function onStockClick(): void {
    pushUndo();
    const stock = table.cardsIn("stock");
    if (stock.length === 0) {
      // Recycle waste → stock: flip each face-down and fly it back, top of
      // waste landing on top of stock.
      const cards = table.cardsIn("waste").reverse();
      for (const c of cards) void table.flip(c.id, false, { animate: false });
      void table.moveCards(
        cards.map((c) => c.id),
        "stock",
      );
      sfx("deal");
      afterMove();
      return;
    }
    const n = Math.min(3, stock.length);
    for (let i = 0; i < n; i++) {
      const c = stock[stock.length - 1 - i];
      void table.flip(c.id, true, { animate: false });
      void table.moveCards([c.id], "waste");
    }
    sfx("flip");
    afterMove();
  }

  function onTap(t: CardTap): void {
    if (kind(t.pile) === "stock") {
      onStockClick();
      return;
    }
    const cards = table.cardsIn(t.pile);
    const card = cards[t.index];
    if (!card) return;
    if (t.index !== cards.length - 1) return;
    if (!card.faceUp) return;
    for (let i = 0; i < 4; i++) {
      const f = "F" + i;
      if (canPlaceOnFoundation(card, f) && t.pile !== f) {
        commitMove([card.id], t.pile, f);
        return;
      }
    }
  }

  function undo(): boolean {
    const snap = ctx.history.undo();
    if (!snap) return false;
    restore(snap as PileSnapshot);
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

  table.reset();
  build();
  if (isKlondikeSaved(ctx.restore) && ctx.restore.piles) {
    restore(ctx.restore.piles);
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
      if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
      }
    },
    newGame,
    undo,
    serialize(): { piles: PileSnapshot } {
      return { piles: table.pileSnapshot() };
    },
    canUndo(): boolean {
      return ctx.history.canUndo();
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
