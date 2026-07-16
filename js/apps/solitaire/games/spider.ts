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
// DOM-typed driver (`.claude/rules/gui-apps.md`'s `.hostEl()` seam): checked
// with the real `dom` lib by tsconfig.drivers.json, zero `any`. See
// `./types.ts` for the shared card-engine seam + GameCtx/GameHandle
// vocabulary (also used by klondike/freecell/pyramid.ts).

import {
  SUITS,
  makeDecks,
  shuffle,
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
  staggerSequence,
  sfx,
  getMeta,
  setMeta,
  type Card,
  type CardSnap,
  type Pile,
  type Dnd,
  type GameCtx,
  type Suit,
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

export function mount(boardEl: HTMLElement, ctx: GameCtx) {
  let piles: Record<string, Pile> = {};
  let dnd: Dnd | null = null;
  let won = false;
  let completed = 0;
  let suits: number = getMeta().spiderSuits || 1;

  function suitsFor(level: number): Suit[] {
    if (level === 1) return ["♠"];
    if (level === 2) return ["♠", "♥"];
    return SUITS;
  }

  function build(): void {
    boardEl.replaceChildren();
    piles = {};
    piles.stock = makePile({
      id: "stock",
      type: "stock",
      x: (NCOLS - 1) * STEP,
      y: TOP_Y,
      labelIcon: "px-reload",
    });
    piles.done = makePile({
      id: "done",
      type: "foundation",
      x: 0,
      y: TOP_Y,
      labelIcon: "px-check",
    });
    for (let i = 0; i < NCOLS; i++) {
      const tid = "T" + i;
      piles[tid] = makePile({ id: tid, type: "tableau", x: i * STEP, y: TABLEAU_Y });
      (piles[tid] as Pile).maxHeight = TABLEAU_MAX_H;
    }
    for (const p of Object.values(piles)) boardEl.appendChild(p.el);
  }

  let cancelDeal: (() => void) | null = null;
  function deal(): void {
    won = false;
    completed = 0;
    if (cancelDeal) cancelDeal();
    const deck = shuffle([...makeDecks(2, suitsFor(suits))]);
    let idx = 0;
    const order: { pile: Pile; idx: number }[] = [];
    for (let col = 0; col < NCOLS; col++) {
      const n = col < 4 ? 6 : 5;
      for (let i = 0; i < n; i++) {
        const card = deck[idx++] as Card;
        card.faceUp = i === n - 1;
        const t = piles["T" + col] as Pile;
        pushCard(t, card, boardEl);
        order.push({ pile: t, idx: t.cards.length - 1 });
      }
    }
    while (idx < deck.length) {
      const card = deck[idx++] as Card;
      card.faceUp = false;
      pushCard(piles.stock as Pile, card, boardEl);
    }
    relayout(piles.stock as Pile);
    const stock = piles.stock as Pile;
    const sx = stock.x,
      sy = stock.y;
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
    // Spider has 54 cards to deal; speed up the stagger a touch.
    cancelDeal = staggerSequence(
      order.length,
      (i) => {
        const o = order[i];
        if (o) animateToSlot(o.pile, o.idx);
      },
      25,
    );
    ctx.history.clear();
  }

  function snapshot(): SpiderSnapshot {
    const snap: SpiderSnapshot = { completed };
    for (const [pid, p] of Object.entries(piles)) {
      snap[pid] = p.cards.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp }));
    }
    return snap;
  }

  function restore(snap: SpiderSnapshot): void {
    completed = snap.completed || 0;
    for (const p of Object.values(piles)) p.cards = [];
    for (const [pileId, list] of Object.entries(snap)) {
      if (pileId === "completed") continue;
      const p = piles[pileId];
      if (!p || !Array.isArray(list)) continue;
      for (const c of list) {
        const card: Card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp };
        p.cards.push(card);
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, c.faceUp);
      }
    }
    relayoutAll(piles);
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
      const p = piles["T" + i] as Pile;
      if (p.cards.length < 13) continue;
      const tail = p.cards.slice(-13);
      const suit = (tail[0] as Card).suit;
      let ok = true;
      for (let j = 0; j < 13; j++) {
        const c = tail[j] as Card;
        if (!c.faceUp) {
          ok = false;
          break;
        }
        if (c.suit !== suit) {
          ok = false;
          break;
        }
        if (c.rank !== 13 - j) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      // Remove the run from this column entirely. We don't need to keep
      // the cards visible; fade them out via DOM removal.
      for (let j = 0; j < 13; j++) {
        const c = p.cards.pop() as Card;
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) el.remove();
      }
      completed++;
      // Flip the new top of the column if face-down
      const top = topCard(p);
      if (top && !top.faceUp) {
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${top.id}"]`);
        if (el) flipCard(el, () => setFaceUp(el, top, true));
      }
      relayout(p);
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

  function canPlaceOnTableau(card: Card, tpile: Pile): boolean {
    const top = topCard(tpile);
    if (!top) return true;
    if (!top.faceUp) return false;
    // Spider: build down by rank regardless of suit.
    return top.rank === card.rank + 1;
  }

  function isSameSuitRun(cards: Card[]): boolean {
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1] as Card,
        b = cards[i] as Card;
      if (a.suit !== b.suit) return false;
      if (a.rank !== b.rank + 1) return false;
    }
    return true;
  }

  function canDrag(card: Card, pile: Pile, idx: number): Card[] | null {
    if (!card.faceUp) return null;
    if (pile.type !== "tableau") return null;
    const tail = pile.cards.slice(idx);
    if (!tail.every((c) => c.faceUp)) return null;
    if (!isSameSuitRun(tail)) return null;
    return tail;
  }

  function canDrop(picks: Card[], _fromPile: Pile, toPile: Pile): boolean {
    if (toPile.type !== "tableau") return false;
    return canPlaceOnTableau(picks[0] as Card, toPile);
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
    if (pile.type !== "stock" || pile.cards.length === 0) return;
    // Disallow dealing if any column is empty
    for (let i = 0; i < NCOLS; i++) {
      if ((piles["T" + i] as Pile).cards.length === 0) {
        sfx("invalid");
        return;
      }
    }
    pushUndo();
    const destSlots: { pile: Pile; idx: number }[] = [];
    for (let i = 0; i < NCOLS; i++) {
      const c = pile.cards.pop();
      if (!c) break;
      c.faceUp = true;
      const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
      if (el) setFaceUp(el, c, true);
      const t = piles["T" + i] as Pile;
      t.cards.push(c);
      destSlots.push({ pile: t, idx: t.cards.length - 1 });
    }
    relayout(pile);
    const moves = destSlots.map((d) => animateToSlot(d.pile, d.idx));
    Promise.all(moves);
    sfx("deal");
    afterMove();
  }

  function onTap(_card: Card, pile: Pile, _idx: number): void {
    if (pile.type === "stock") {
      onStockClick(pile);
      return;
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
    restore(snap as SpiderSnapshot);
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

  function setDifficulty(level: number): void {
    if (![1, 2, 4].includes(level)) return;
    suits = level;
    setMeta({ spiderSuits: level });
    newGame();
  }

  build();
  if (isSpiderSaved(ctx.restore) && ctx.restore.piles) {
    for (const [pileId, list] of Object.entries(ctx.restore.piles)) {
      const p = piles[pileId];
      if (!p || !Array.isArray(list)) continue;
      for (const c of list) {
        const card: Card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp };
        pushCard(p, card, boardEl);
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, c.faceUp);
      }
    }
    completed = 0; // `restore.completed` lives on `ctx.restore.piles.completed`, not
    // here — mirrors the pre-port code exactly (this branch never read it either).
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
      dnd?.detach();
      boardEl.replaceChildren();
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
