// FreeCell.
//
// Layout:
//   Row 1 (y=0):     [C0] [C1] [C2] [C3]   [F0] [F1] [F2] [F3]
//   Row 2 (y=tab):   T0   T1   T2   T3   T4   T5   T6   T7
//
// Rules:
//   - 52 cards dealt face-up. Cols 0–3: 7 cards each. Cols 4–7: 6 cards.
//   - Cells hold one card each.
//   - Tableau builds down alternating color (red on black, black on red).
//   - Foundations build up by suit, A→K.
//   - Move one card at a time, but multi-card "supermoves" are allowed
//     up to (1 + free cells) * 2^(empty columns) cards at once. The
//     destination column itself, if empty, doesn't count toward the
//     empty-columns multiplier.
//   - Empty tableau accepts any card.
//
// DOM-free rule module (#627 Phase 4) over the CardTable widget — see
// klondike.ts for the pattern.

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
export const MIN_W = 8 * CARD_W + 7 * GAP; // 592
export const MIN_H = 4 * CARD_H + 6 * GAP + 100;
const TOP_Y = 0;
const TABLEAU_Y = CARD_H + 24;

export const id = "freecell";
export const label = "FreeCell";

type PileSnapshot = Record<string, CardSnap[]>;
interface FreecellSaved {
  piles?: PileSnapshot;
}
function isFreecellSaved(x: unknown): x is FreecellSaved {
  return typeof x === "object" && x !== null && "piles" in x;
}

const kind = (pid: PileId): "cell" | "foundation" | "tableau" =>
  pid.startsWith("C") ? "cell" : pid.startsWith("F") ? "foundation" : "tableau";

export function mount(table: CardTable, ctx: GameCtx): GameHandle {
  let won = false;

  function build(): void {
    table.setPiles([
      ...Array.from({ length: 4 }, (_, i) => ({
        id: "C" + i,
        type: "cell" as const,
        x: i * STEP,
        y: TOP_Y,
        label: "○",
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: "F" + i,
        type: "foundation" as const,
        x: (4 + i) * STEP,
        y: TOP_Y,
        label: SUITS[i],
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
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
    const cols: CardSpec[][] = Array.from({ length: 8 }, () => []);
    const dealOrder: CardId[] = [];
    for (let i = 0; i < deck.length; i++) {
      const card = deck[i];
      card.faceUp = true;
      cols[i % 8].push(card);
      dealOrder.push(card.id);
    }
    for (let col = 0; col < 8; col++) void table.place("T" + col, cols[col]);
    sfx("deal");
    // Cards arrive from a notional "deck" spot — the first cell's position
    // serves as the deal origin so the animation comes from the top row.
    void table.dealAnimate("C0", dealOrder);
    cancelDeal = () => table.cancelDeal();
    ctx.history.clear();
  }

  function pushUndo(): void {
    ctx.history.commit(table.pileSnapshot());
  }

  function restore(snap: PileSnapshot): void {
    for (const [pileId, list] of Object.entries(snap)) {
      void table.place(
        pileId,
        list.map((c) => ({ ...c, faceUp: true })),
      );
    }
  }

  function afterMove(): void {
    ctx.markDirty?.();
    checkWin();
    if (!won) maybeAutoFinish();
  }

  // Returns true if the board can drain to all foundations using only
  // foundation moves (no cross-tableau help required). Brute-force sim.
  function virtualCanFinish(): boolean {
    const tabs: CardSpec[][] = [];
    for (let i = 0; i < 8; i++) tabs.push(table.cardsIn("T" + i));
    const cs: CardSpec[][] = [];
    for (let i = 0; i < 4; i++) cs.push(table.cardsIn("C" + i));
    const fs: CardSpec[][] = [];
    for (let i = 0; i < 4; i++) fs.push(table.cardsIn("F" + i));
    const placeOn = (f: CardSpec[], card: CardSpec): boolean => {
      if (f.length === 0) return card.rank === 1;
      const t = f[f.length - 1];
      return t.suit === card.suit && t.rank === card.rank - 1;
    };
    let remaining = tabs.reduce((s, t) => s + t.length, 0) + cs.reduce((s, c) => s + c.length, 0);
    while (remaining > 0) {
      let moved = false;
      const tryFrom = (arr: CardSpec[][]): boolean => {
        for (const x of arr) {
          if (!x.length) continue;
          const top = x[x.length - 1];
          for (const f of fs) {
            if (placeOn(f, top)) {
              x.pop();
              f.push(top);
              remaining--;
              return true;
            }
          }
        }
        return false;
      };
      moved = tryFrom(tabs) || tryFrom(cs);
      if (!moved) return false;
    }
    return true;
  }

  function autoStep(): boolean {
    const tryFrom = (pid: PileId): boolean => {
      const top = table.topCardOf(pid);
      if (!top) return false;
      for (let j = 0; j < 4; j++) {
        if (canPlaceOnFoundation(top, "F" + j)) {
          void table.moveCards([top.id], "F" + j);
          return true;
        }
      }
      return false;
    };
    for (let i = 0; i < 8; i++) if (tryFrom("T" + i)) return true;
    for (let i = 0; i < 4; i++) if (tryFrom("C" + i)) return true;
    return false;
  }

  let autoTimer: ReturnType<typeof setTimeout> | null = null;
  function maybeAutoFinish(): void {
    if (autoTimer) return;
    if (won) return;
    if (!virtualCanFinish()) return;
    const step = (): void => {
      autoTimer = null;
      if (!autoStep()) {
        checkWin();
        return;
      }
      autoTimer = setTimeout(step, 100);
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

  function emptyCells(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) if (table.cardsIn("C" + i).length === 0) n++;
    return n;
  }

  function emptyTableaus(excludeId: string | null = null): number {
    let n = 0;
    for (let i = 0; i < 8; i++) {
      const tid = "T" + i;
      if (table.cardsIn(tid).length === 0 && tid !== excludeId) n++;
    }
    return n;
  }

  function maxMoveSize(destEmpty: string | null): number {
    return (1 + emptyCells()) * Math.pow(2, emptyTableaus(destEmpty ? destEmpty : null));
  }

  function canPlaceOnFoundation(card: CardSpec, fpile: PileId): boolean {
    const top = table.topCardOf(fpile);
    if (!top) return card.rank === 1;
    return top.suit === card.suit && top.rank === card.rank - 1;
  }

  function canPlaceOnTableau(card: CardSpec, tpile: PileId): boolean {
    const top = table.topCardOf(tpile);
    if (!top) return true;
    return isRed(card) !== isRed(top) && top.rank === card.rank + 1;
  }

  function isValidRun(cards: CardSpec[]): boolean {
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1],
        b = cards[i];
      if (isRed(a) === isRed(b)) return false;
      if (a.rank !== b.rank + 1) return false;
    }
    return true;
  }

  function canDrag(t: CardTap): CardId[] | null {
    const cards = table.cardsIn(t.pile);
    const card = cards[t.index];
    if (!card) return null;
    const k = kind(t.pile);
    if (k === "foundation") return [card.id];
    if (k === "cell") return [card.id];
    if (k === "tableau") {
      const tail = cards.slice(t.index);
      if (!isValidRun(tail)) return null;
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
    if (k === "cell") {
      if (picks.length !== 1) return false;
      return table.cardsIn(to).length === 0;
    }
    if (k === "tableau") {
      if (!canPlaceOnTableau(first, to)) return false;
      const destEmpty = table.cardsIn(to).length === 0 ? to : null;
      return picks.length <= maxMoveSize(destEmpty);
    }
    return false;
  }

  function commitMove(picks: CardId[], _from: PileId, to: PileId): void {
    pushUndo();
    void table.moveCards(picks, to);
    afterMove();
  }

  function autoFoundationFor(card: CardSpec, fromPile: PileId): PileId | null {
    for (let i = 0; i < 4; i++) {
      const f = "F" + i;
      if (f === fromPile) continue;
      if (canPlaceOnFoundation(card, f)) return f;
    }
    return null;
  }

  function firstEmptyCell(): PileId | null {
    for (let i = 0; i < 4; i++) {
      if (table.cardsIn("C" + i).length === 0) return "C" + i;
    }
    return null;
  }

  function onTap(t: CardTap): void {
    // Top card only — auto-place to foundation, else to an empty cell.
    const cards = table.cardsIn(t.pile);
    const card = cards[t.index];
    if (!card || t.index !== cards.length - 1) return;
    const f = autoFoundationFor(card, t.pile);
    if (f) {
      commitMove([card.id], t.pile, f);
      return;
    }
    // From tableau only, also try moving to a cell (handy quick stash).
    if (kind(t.pile) === "tableau") {
      const empty = firstEmptyCell();
      if (empty) commitMove([card.id], t.pile, empty);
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
  if (isFreecellSaved(ctx.restore) && ctx.restore.piles) {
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
