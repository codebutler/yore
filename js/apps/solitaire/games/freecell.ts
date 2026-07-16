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
// DOM-typed driver (`.claude/rules/gui-apps.md`'s `.hostEl()` seam): checked
// with the real `dom` lib by tsconfig.drivers.json, zero `any`. See
// `./types.ts` for the shared card-engine seam + GameCtx/GameHandle
// vocabulary (also used by klondike/spider/pyramid.ts).

import {
  SUITS,
  makeDeck,
  shuffle,
  isRed,
  makePile,
  pushCard,
  topCard,
  relayout,
  relayoutAll,
  animateToSlot,
  setFaceUp,
  CARD_W,
  CARD_H,
  makeDnd,
  winWaterfall,
  staggerSequence,
  sfx,
  type Card,
  type CardSnap,
  type Pile,
  type Dnd,
  type GameCtx,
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

export function mount(boardEl: HTMLElement, ctx: GameCtx) {
  let piles: Record<string, Pile> = {};
  let dnd: Dnd | null = null;
  let won = false;

  function build(): void {
    boardEl.replaceChildren();
    piles = {};
    for (let i = 0; i < 4; i++) {
      piles["C" + i] = makePile({
        id: "C" + i,
        type: "cell",
        x: i * STEP,
        y: TOP_Y,
        label: "○",
      });
    }
    for (let i = 0; i < 4; i++) {
      piles["F" + i] = makePile({
        id: "F" + i,
        type: "foundation",
        x: (4 + i) * STEP,
        y: TOP_Y,
        label: SUITS[i],
      });
    }
    for (let i = 0; i < 8; i++) {
      piles["T" + i] = makePile({
        id: "T" + i,
        type: "tableau",
        x: i * STEP,
        y: TABLEAU_Y,
      });
    }
    for (const p of Object.values(piles)) boardEl.appendChild(p.el);
  }

  let cancelDeal: (() => void) | null = null;
  function deal(): void {
    won = false;
    if (cancelDeal) cancelDeal();
    const deck = shuffle(makeDeck(0));
    const order: { pile: Pile; idx: number }[] = [];
    for (let i = 0; i < deck.length; i++) {
      const card = deck[i] as Card;
      card.faceUp = true;
      const t = piles["T" + (i % 8)] as Pile;
      pushCard(t, card, boardEl);
      order.push({ pile: t, idx: t.cards.length - 1 });
    }
    // Cards arrive from a notional "deck" spot — pick the first cell's
    // position as a deal origin so the animation comes from the top row.
    const c0 = piles.C0 as Pile;
    const sx = c0.x,
      sy = c0.y;
    for (const o of order) {
      const card = o.pile.cards[o.idx];
      const el = card ? boardEl.querySelector<HTMLElement>(`.card[data-id="${card.id}"]`) : null;
      if (el) {
        el.style.left = sx + "px";
        el.style.top = sy + "px";
        el.style.zIndex = "999";
      }
    }
    sfx("deal");
    cancelDeal = staggerSequence(order.length, (i) => {
      const o = order[i];
      if (o) animateToSlot(o.pile, o.idx);
    });
    ctx.history.clear();
  }

  function snapshot(): PileSnapshot {
    const snap: PileSnapshot = {};
    for (const [pid, p] of Object.entries(piles)) {
      snap[pid] = p.cards.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp }));
    }
    return snap;
  }

  function restore(snap: PileSnapshot): void {
    for (const p of Object.values(piles)) p.cards = [];
    for (const [pileId, list] of Object.entries(snap)) {
      const p = piles[pileId];
      if (!p) continue;
      for (const c of list) {
        const card: Card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: true };
        p.cards.push(card);
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, true);
      }
    }
    relayoutAll(piles);
  }

  function pushUndo(): void {
    ctx.history.commit(snapshot());
  }
  function afterMove(): void {
    ctx.markDirty?.();
    checkWin();
    if (!won) maybeAutoFinish();
  }

  // Returns true if the board can drain to all foundations using only
  // foundation moves (no cross-tableau help required). Brute-force sim.
  function virtualCanFinish(): boolean {
    const tabs: Card[][] = [];
    for (let i = 0; i < 8; i++) tabs.push((piles["T" + i] as Pile).cards.slice());
    const cs: Card[][] = [];
    for (let i = 0; i < 4; i++) cs.push((piles["C" + i] as Pile).cards.slice());
    const fs: Card[][] = [];
    for (let i = 0; i < 4; i++) fs.push((piles["F" + i] as Pile).cards.slice());
    const placeOn = (f: Card[], card: Card): boolean => {
      if (f.length === 0) return card.rank === 1;
      const t = f[f.length - 1] as Card;
      return t.suit === card.suit && t.rank === card.rank - 1;
    };
    let remaining = tabs.reduce((s, t) => s + t.length, 0) + cs.reduce((s, c) => s + c.length, 0);
    while (remaining > 0) {
      let moved = false;
      const tryFrom = (arr: Card[][]): boolean => {
        for (const x of arr) {
          if (!x.length) continue;
          const top = x[x.length - 1] as Card;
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
    const tryFrom = (pile: Pile): boolean => {
      if (!pile.cards.length) return false;
      const top = pile.cards[pile.cards.length - 1] as Card;
      for (let j = 0; j < 4; j++) {
        const f = piles["F" + j] as Pile;
        if (canPlaceOnFoundation(top, f)) {
          pile.cards.pop();
          f.cards.push(top);
          animateToSlot(f, f.cards.length - 1);
          relayout(pile);
          return true;
        }
      }
      return false;
    };
    for (let i = 0; i < 8; i++) if (tryFrom(piles["T" + i] as Pile)) return true;
    for (let i = 0; i < 4; i++) if (tryFrom(piles["C" + i] as Pile)) return true;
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
    for (let i = 0; i < 4; i++) if ((piles["F" + i] as Pile).cards.length !== 13) return false;
    return true;
  }

  function checkWin(): void {
    if (won || !isWin()) return;
    won = true;
    sfx("win");
    ctx.onWin?.();
    const els: HTMLElement[] = [];
    for (let i = 0; i < 4; i++) {
      const p = piles["F" + i] as Pile;
      for (let j = p.cards.length - 1; j >= 0; j--) {
        const card = p.cards[j] as Card;
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${card.id}"]`);
        if (el) els.push(el);
      }
    }
    winWaterfall(boardEl, els);
  }

  function emptyCells(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) if ((piles["C" + i] as Pile).cards.length === 0) n++;
    return n;
  }

  function emptyTableaus(excludeId: string | null = null): number {
    let n = 0;
    for (let i = 0; i < 8; i++) {
      const t = piles["T" + i] as Pile;
      if (t.cards.length === 0 && t.id !== excludeId) n++;
    }
    return n;
  }

  function maxMoveSize(destEmpty: string | null): number {
    return (1 + emptyCells()) * Math.pow(2, emptyTableaus(destEmpty ? destEmpty : null));
  }

  function canPlaceOnFoundation(card: Card, fpile: Pile): boolean {
    const top = topCard(fpile);
    if (!top) return card.rank === 1;
    return top.suit === card.suit && top.rank === card.rank - 1;
  }

  function canPlaceOnTableau(card: Card, tpile: Pile): boolean {
    const top = topCard(tpile);
    if (!top) return true;
    return isRed(card) !== isRed(top) && top.rank === card.rank + 1;
  }

  function isValidRun(cards: Card[]): boolean {
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1] as Card,
        b = cards[i] as Card;
      if (isRed(a) === isRed(b)) return false;
      if (a.rank !== b.rank + 1) return false;
    }
    return true;
  }

  function canDrag(card: Card, pile: Pile, idx: number): Card[] | null {
    if (pile.type === "foundation") return [card];
    if (pile.type === "cell") return [card];
    if (pile.type === "tableau") {
      const tail = pile.cards.slice(idx);
      if (!isValidRun(tail)) return null;
      return tail;
    }
    return null;
  }

  function canDrop(picks: Card[], _fromPile: Pile, toPile: Pile): boolean {
    if (toPile.type === "foundation") {
      if (picks.length !== 1) return false;
      return canPlaceOnFoundation(picks[0] as Card, toPile);
    }
    if (toPile.type === "cell") {
      if (picks.length !== 1) return false;
      return toPile.cards.length === 0;
    }
    if (toPile.type === "tableau") {
      if (!canPlaceOnTableau(picks[0] as Card, toPile)) return false;
      const destEmpty = toPile.cards.length === 0 ? toPile.id : null;
      return picks.length <= maxMoveSize(destEmpty);
    }
    return false;
  }

  function onCommit(picks: Card[], fromPile: Pile, toPile: Pile): void {
    pushUndo();
    fromPile.cards.length -= picks.length;
    const startIdx = toPile.cards.length;
    for (const c of picks) toPile.cards.push(c);
    const moves: Promise<void>[] = [];
    for (let i = 0; i < picks.length; i++) {
      moves.push(animateToSlot(toPile, startIdx + i));
    }
    relayout(fromPile);
    Promise.all(moves);
    afterMove();
  }

  function autoFoundationFor(card: Card, fromPile: Pile): Pile | null {
    for (let i = 0; i < 4; i++) {
      const f = piles["F" + i] as Pile;
      if (f === fromPile) continue;
      if (canPlaceOnFoundation(card, f)) return f;
    }
    return null;
  }

  function firstEmptyCell(): Pile | null {
    for (let i = 0; i < 4; i++) {
      const c = piles["C" + i] as Pile;
      if (c.cards.length === 0) return c;
    }
    return null;
  }

  function onTap(card: Card, pile: Pile, idx: number): void {
    // Top card only — auto-place to foundation, else to an empty cell.
    if (idx !== pile.cards.length - 1) return;
    const f = autoFoundationFor(card, pile);
    if (f) {
      onCommit([card], pile, f);
      return;
    }
    // From tableau only, also try moving to a cell (handy quick stash).
    if (pile.type === "tableau") {
      const empty = firstEmptyCell();
      if (empty) onCommit([card], pile, empty);
    }
  }

  function onDoubleTap(card: Card, pile: Pile, idx: number): void {
    onTap(card, pile, idx);
  }

  function getPiles(): Record<string, Pile> {
    return piles;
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
    boardEl.replaceChildren();
    build();
    deal();
    sfx("deal");
    ctx.markDirty?.();
  }

  build();
  if (isFreecellSaved(ctx.restore) && ctx.restore.piles) {
    for (const [pileId, list] of Object.entries(ctx.restore.piles)) {
      const p = piles[pileId];
      if (!p) continue;
      for (const c of list) {
        const card: Card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: true };
        pushCard(p, card, boardEl);
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, true);
      }
    }
    relayoutAll(piles);
  } else {
    deal();
  }

  dnd = makeDnd({
    board: boardEl,
    getPiles,
    canDrag,
    canDrop,
    onCommit,
    onTap,
    onDoubleTap,
  });
  dnd.attach();

  return {
    id,
    label,
    unmount(): void {
      if (cancelDeal) cancelDeal();
      if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
      }
      dnd?.detach();
      boardEl.replaceChildren();
    },
    newGame,
    undo,
    serialize(): { piles: PileSnapshot } {
      return { piles: snapshot() };
    },
    canUndo(): boolean {
      return ctx.history.canUndo();
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
