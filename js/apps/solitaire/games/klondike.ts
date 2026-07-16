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
// DOM-typed driver (`.claude/rules/gui-apps.md`'s `.hostEl()` seam): checked
// with the real `dom` lib by tsconfig.drivers.json, zero `any`. The
// card-engine + GameCtx/GameHandle vocabulary is imported from the shared
// `./types.ts` seam (also used by freecell/spider/pyramid.ts) rather than
// reaching into the untyped card-engine modules directly.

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
  flipCard,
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

export function mount(boardEl: HTMLElement, ctx: GameCtx) {
  let piles: Record<string, Pile> = {};
  let dnd: Dnd | null = null;
  let won = false;

  function build(): void {
    boardEl.replaceChildren();
    piles = {};
    piles.stock = makePile({ id: "stock", type: "stock", x: 0, y: TOP_Y, labelIcon: "px-reload" });
    piles.waste = makePile({ id: "waste", type: "waste", x: STEP, y: TOP_Y, fanX: 14 });
    for (let i = 0; i < 4; i++) {
      const fid = "F" + i;
      piles[fid] = makePile({
        id: fid,
        type: "foundation",
        x: (3 + i) * STEP,
        y: TOP_Y,
        label: SUITS[i],
      });
    }
    for (let i = 0; i < 7; i++) {
      const tid = "T" + i;
      piles[tid] = makePile({ id: tid, type: "tableau", x: i * STEP, y: TABLEAU_Y });
    }
    for (const p of Object.values(piles)) boardEl.appendChild(p.el);
  }

  let cancelDeal: (() => void) | null = null;
  function deal(): void {
    won = false;
    if (cancelDeal) cancelDeal();
    const deck = shuffle(makeDeck(0));
    let idx = 0;
    const tableauOrder: { pile: Pile; idx: number }[] = []; // animated cards, in deal order
    for (let col = 0; col < 7; col++) {
      for (let row = 0; row <= col; row++) {
        const card = deck[idx++] as Card;
        card.faceUp = row === col;
        pushCard(piles["T" + col] as Pile, card, boardEl);
        const t = piles["T" + col] as Pile;
        tableauOrder.push({ pile: t, idx: t.cards.length - 1 });
      }
    }
    while (idx < deck.length) {
      const card = deck[idx++] as Card;
      card.faceUp = false;
      pushCard(piles.stock as Pile, card, boardEl);
    }
    // Stock cards land at the stock origin — no animation needed.
    relayout(piles.stock as Pile);
    // Tableau cards: park them at the stock origin, then stagger-animate
    // each one to its slot.
    const sx = (piles.stock as Pile).x,
      sy = (piles.stock as Pile).y;
    for (const t of tableauOrder) {
      const card = t.pile.cards[t.idx];
      const el = card ? boardEl.querySelector<HTMLElement>(`.card[data-id="${card.id}"]`) : null;
      if (el) {
        el.style.left = sx + "px";
        el.style.top = sy + "px";
        el.style.zIndex = "999";
      }
    }
    sfx("deal");
    cancelDeal = staggerSequence(tableauOrder.length, (i) => {
      const t = tableauOrder[i];
      if (t) animateToSlot(t.pile, t.idx);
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
        const card: Card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp };
        p.cards.push(card);
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, c.faceUp);
      }
    }
    relayoutAll(piles);
  }

  // Push the current (pre-move) state to history. Call BEFORE mutating
  // piles so undo can pop back to where we were.
  function pushUndo(): void {
    ctx.history.commit(snapshot());
  }

  function afterMove(): void {
    ctx.markDirty?.();
    checkWin();
    if (!won) maybeAutoFinish();
  }

  function isAutoFinishable(): boolean {
    if ((piles.stock as Pile).cards.length > 0) return false;
    if ((piles.waste as Pile).cards.length > 0) return false;
    for (let i = 0; i < 7; i++) {
      const t = piles["T" + i] as Pile;
      if (t.cards.some((c) => !c.faceUp)) return false;
    }
    return true;
  }

  function autoStep(): boolean {
    for (let i = 0; i < 7; i++) {
      const t = piles["T" + i] as Pile;
      if (!t.cards.length) continue;
      const top = t.cards[t.cards.length - 1] as Card;
      for (let j = 0; j < 4; j++) {
        const f = piles["F" + j] as Pile;
        if (canPlaceOnFoundation(top, f)) {
          t.cards.pop();
          f.cards.push(top);
          animateToSlot(f, f.cards.length - 1);
          relayout(t);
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

  function canPlaceOnFoundation(card: Card, fpile: Pile): boolean {
    const top = topCard(fpile);
    if (!top) return card.rank === 1;
    return top.suit === card.suit && top.rank === card.rank - 1;
  }

  function canPlaceOnTableau(card: Card, tpile: Pile): boolean {
    const top = topCard(tpile);
    if (!top) return card.rank === 13;
    if (!top.faceUp) return false;
    return isRed(card) !== isRed(top) && top.rank === card.rank + 1;
  }

  function canDrag(card: Card, pile: Pile, idx: number): Card[] | null {
    if (!card.faceUp) return null;
    if (pile.type === "foundation") return [card];
    if (pile.type === "waste") {
      if (idx !== pile.cards.length - 1) return null;
      return [card];
    }
    if (pile.type === "tableau") {
      const tail = pile.cards.slice(idx);
      for (let i = 1; i < tail.length; i++) {
        const a = tail[i - 1] as Card,
          b = tail[i] as Card;
        if (!b.faceUp) return null;
        if (isRed(a) === isRed(b)) return null;
        if (a.rank !== b.rank + 1) return null;
      }
      return tail;
    }
    return null;
  }

  function canDrop(picks: Card[], _fromPile: Pile, toPile: Pile): boolean {
    if (toPile.type === "foundation") {
      if (picks.length !== 1) return false;
      return canPlaceOnFoundation(picks[0] as Card, toPile);
    }
    if (toPile.type === "tableau") {
      return canPlaceOnTableau(picks[0] as Card, toPile);
    }
    return false;
  }

  function onCommit(picks: Card[], fromPile: Pile, toPile: Pile): void {
    pushUndo();
    fromPile.cards.length -= picks.length;
    const startIdx = toPile.cards.length;
    for (const c of picks) toPile.cards.push(c);
    // Animate each picked card from its old position to its new slot.
    // animateToSlot reads existing style.left/top as the start, so we
    // must NOT relayout toPile before this loop runs.
    const moves: Promise<void>[] = [];
    for (let i = 0; i < picks.length; i++) {
      moves.push(animateToSlot(toPile, startIdx + i));
    }
    relayout(fromPile);
    Promise.all(moves).then(() => {
      if (fromPile.type === "tableau") {
        const top = topCard(fromPile);
        if (top && !top.faceUp) {
          const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${top.id}"]`);
          if (el) flipCard(el, () => setFaceUp(el, top, true));
        }
      }
    });
    afterMove();
  }

  function onStockClick(pile: Pile): void {
    if (pile.type !== "stock") return;
    pushUndo();
    if (pile.cards.length === 0) {
      // Recycle waste → stock. Animate each card flipping face-down
      // and flying back to the stock origin.
      const waste = piles.waste as Pile;
      const cards = waste.cards.slice().reverse(); // reverse so top of waste lands on top of stock
      waste.cards.length = 0;
      for (const c of cards) {
        c.faceUp = false;
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, c, false);
        pile.cards.push(c);
      }
      // Animate each stock card to its slot (all stack at same spot so
      // they collapse with a quick FLIP from the old waste positions).
      const moves: Promise<void>[] = [];
      for (let i = 0; i < pile.cards.length; i++) moves.push(animateToSlot(pile, i));
      Promise.all(moves);
      relayout(waste);
      sfx("deal");
      afterMove();
      return;
    }
    const n = Math.min(3, pile.cards.length);
    const drawn: Card[] = [];
    for (let i = 0; i < n; i++) {
      const c = pile.cards.pop() as Card;
      c.faceUp = true;
      const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
      if (el) setFaceUp(el, c, true);
      (piles.waste as Pile).cards.push(c);
      drawn.push(c);
    }
    relayout(pile);
    // Animate each new waste card to its fan position
    const waste = piles.waste as Pile;
    const wasteStart = waste.cards.length - drawn.length;
    const moves: Promise<void>[] = [];
    for (let i = 0; i < drawn.length; i++) {
      moves.push(animateToSlot(waste, wasteStart + i));
    }
    Promise.all(moves);
    sfx("flip");
    afterMove();
  }

  function onTap(card: Card, pile: Pile, idx: number): void {
    if (pile.type === "stock") {
      onStockClick(pile);
      return;
    }
    if (idx !== pile.cards.length - 1) return;
    if (!card.faceUp) return;
    for (let i = 0; i < 4; i++) {
      const f = piles["F" + i] as Pile;
      if (canPlaceOnFoundation(card, f) && pile !== f) {
        onCommit([card], pile, f);
        return;
      }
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
  if (isKlondikeSaved(ctx.restore) && ctx.restore.piles) {
    // Restore mode: create cards from snapshot. Cards in snapshot have no
    // DOM yet, so push them through pushCard first (which makes the el),
    // then re-apply faceUp + relayout.
    for (const [pileId, list] of Object.entries(ctx.restore.piles)) {
      const p = piles[pileId];
      if (!p) continue;
      for (const c of list) {
        const card: Card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp };
        pushCard(p, card, boardEl);
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, c.faceUp);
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
    onStockClick,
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
