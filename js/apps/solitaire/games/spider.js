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

import { makeDecks, shuffle, SUITS } from "../../../card-engine/deck.js";
import {
  makePile,
  pushCard,
  topCard,
  relayout,
  relayoutAll,
  animateToSlot,
} from "../../../card-engine/pile.js";
import { setFaceUp, CARD_W, CARD_H } from "../../../card-engine/card-el.js";
import { makeDnd } from "../../../card-engine/dnd.js";
import { flipCard, staggerSequence } from "../../../card-engine/anim.js";
import { play as sfx } from "../../../card-engine/sfx.js";
import { getMeta, setMeta } from "../../../card-engine/persist.js";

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

export function mount(boardEl, ctx) {
  let piles = {};
  let dnd = null;
  let won = false;
  let completed = 0;
  let suits = getMeta().spiderSuits || 1;

  function suitsFor(level) {
    if (level === 1) return ["♠"];
    if (level === 2) return ["♠", "♥"];
    return SUITS;
  }

  function build() {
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
      piles[tid].maxHeight = TABLEAU_MAX_H;
    }
    for (const p of Object.values(piles)) boardEl.appendChild(p.el);
  }

  let cancelDeal = null;
  function deal() {
    won = false;
    completed = 0;
    if (cancelDeal) cancelDeal();
    const deck = shuffle([...makeDecks(2, suitsFor(suits))]);
    let idx = 0;
    const order = [];
    for (let col = 0; col < NCOLS; col++) {
      const n = col < 4 ? 6 : 5;
      for (let i = 0; i < n; i++) {
        const card = deck[idx++];
        card.faceUp = i === n - 1;
        pushCard(piles["T" + col], card, boardEl);
        order.push({ pile: piles["T" + col], idx: piles["T" + col].cards.length - 1 });
      }
    }
    while (idx < deck.length) {
      const card = deck[idx++];
      card.faceUp = false;
      pushCard(piles.stock, card, boardEl);
    }
    relayout(piles.stock);
    const sx = piles.stock.x,
      sy = piles.stock.y;
    for (const o of order) {
      const card = o.pile.cards[o.idx];
      const el = boardEl.querySelector(`.card[data-id="${card.id}"]`);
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
        animateToSlot(order[i].pile, order[i].idx);
      },
      25,
    );
    ctx.history.clear();
  }

  function snapshot() {
    const snap = { completed };
    for (const [pid, p] of Object.entries(piles)) {
      snap[pid] = p.cards.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp }));
    }
    return snap;
  }

  function restore(snap) {
    completed = snap.completed || 0;
    for (const p of Object.values(piles)) p.cards = [];
    for (const [pileId, list] of Object.entries(snap)) {
      if (pileId === "completed") continue;
      const p = piles[pileId];
      if (!p || !Array.isArray(list)) continue;
      for (const c of list) {
        const card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp };
        p.cards.push(card);
        const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, c.faceUp);
      }
    }
    relayoutAll(piles);
  }

  function pushUndo() {
    ctx.history.commit(snapshot());
  }
  function afterMove() {
    ctx.markDirty?.();
    checkCompletedRuns();
    checkWin();
  }

  function checkCompletedRuns() {
    for (let i = 0; i < NCOLS; i++) {
      const p = piles["T" + i];
      if (p.cards.length < 13) continue;
      const tail = p.cards.slice(-13);
      const suit = tail[0].suit;
      let ok = true;
      for (let j = 0; j < 13; j++) {
        const c = tail[j];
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
        const c = p.cards.pop();
        const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
        if (el) el.remove();
      }
      completed++;
      // Flip the new top of the column if face-down
      const top = topCard(p);
      if (top && !top.faceUp) {
        const el = boardEl.querySelector(`.card[data-id="${top.id}"]`);
        if (el) flipCard(el, () => setFaceUp(el, top, true));
      }
      relayout(p);
      sfx("win");
      ctx.markDirty?.();
    }
  }

  function isWin() {
    return completed === 8;
  }

  function checkWin() {
    if (won || !isWin()) return;
    won = true;
    sfx("win");
    ctx.onWin?.();
  }

  function canPlaceOnTableau(card, tpile) {
    const top = topCard(tpile);
    if (!top) return true;
    if (!top.faceUp) return false;
    // Spider: build down by rank regardless of suit.
    return top.rank === card.rank + 1;
  }

  function isSameSuitRun(cards) {
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1],
        b = cards[i];
      if (a.suit !== b.suit) return false;
      if (a.rank !== b.rank + 1) return false;
    }
    return true;
  }

  function canDrag(card, pile, idx) {
    if (!card.faceUp) return null;
    if (pile.type !== "tableau") return null;
    const tail = pile.cards.slice(idx);
    if (!tail.every((c) => c.faceUp)) return null;
    if (!isSameSuitRun(tail)) return null;
    return tail;
  }

  function canDrop(picks, fromPile, toPile) {
    if (toPile.type !== "tableau") return false;
    return canPlaceOnTableau(picks[0], toPile);
  }

  function onCommit(picks, fromPile, toPile) {
    pushUndo();
    fromPile.cards.length -= picks.length;
    const startIdx = toPile.cards.length;
    for (const c of picks) toPile.cards.push(c);
    const moves = [];
    for (let i = 0; i < picks.length; i++) {
      moves.push(animateToSlot(toPile, startIdx + i));
    }
    relayout(fromPile);
    Promise.all(moves).then(() => {
      if (fromPile.type === "tableau") {
        const top = topCard(fromPile);
        if (top && !top.faceUp) {
          const el = boardEl.querySelector(`.card[data-id="${top.id}"]`);
          if (el) flipCard(el, () => setFaceUp(el, top, true));
        }
      }
    });
    afterMove();
  }

  function onStockClick(pile) {
    if (pile.type !== "stock" || pile.cards.length === 0) return;
    // Disallow dealing if any column is empty
    for (let i = 0; i < NCOLS; i++) {
      if (piles["T" + i].cards.length === 0) {
        sfx("invalid");
        return;
      }
    }
    pushUndo();
    const destSlots = [];
    for (let i = 0; i < NCOLS; i++) {
      const c = pile.cards.pop();
      if (!c) break;
      c.faceUp = true;
      const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
      if (el) setFaceUp(el, c, true);
      const t = piles["T" + i];
      t.cards.push(c);
      destSlots.push({ pile: t, idx: t.cards.length - 1 });
    }
    relayout(pile);
    const moves = destSlots.map((d) => animateToSlot(d.pile, d.idx));
    Promise.all(moves);
    sfx("deal");
    afterMove();
  }

  function onTap(card, pile, _idx) {
    if (pile.type === "stock") {
      onStockClick(pile);
      return;
    }
  }
  function onDoubleTap(card, pile, idx) {
    onTap(card, pile, idx);
  }

  function getPiles() {
    return piles;
  }

  function undo() {
    const snap = ctx.history.undo();
    if (!snap) return false;
    restore(snap);
    won = false;
    ctx.markDirty?.();
    return true;
  }

  function newGame() {
    won = false;
    boardEl.replaceChildren();
    build();
    deal();
    sfx("deal");
    ctx.markDirty?.();
  }

  function setDifficulty(level) {
    if (![1, 2, 4].includes(level)) return;
    suits = level;
    setMeta({ spiderSuits: level });
    newGame();
  }

  build();
  if (ctx.restore && ctx.restore.piles) {
    for (const [pileId, list] of Object.entries(ctx.restore.piles)) {
      const p = piles[pileId];
      if (!p) continue;
      for (const c of list) {
        const card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp };
        pushCard(p, card, boardEl);
        const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, c.faceUp);
      }
    }
    completed = ctx.restore.completed || 0;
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
    unmount() {
      if (cancelDeal) cancelDeal();
      dnd?.detach();
      boardEl.replaceChildren();
    },
    newGame,
    undo,
    serialize() {
      return { piles: snapshot() };
    },
    canUndo() {
      return ctx.history.canUndo();
    },
    setDifficulty,
    getDifficulty() {
      return suits;
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
