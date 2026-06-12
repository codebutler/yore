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

import { makeDeck, shuffle, isRed, SUITS } from "../../../card-engine/deck.js";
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
import { winWaterfall, staggerSequence } from "../../../card-engine/anim.js";
import { play as sfx } from "../../../card-engine/sfx.js";

const GAP = 16;
const STEP = CARD_W + GAP;
export const MIN_W = 8 * CARD_W + 7 * GAP; // 592
export const MIN_H = 4 * CARD_H + 6 * GAP + 100;
const TOP_Y = 0;
const TABLEAU_Y = CARD_H + 24;

export const id = "freecell";
export const label = "FreeCell";

export function mount(boardEl, ctx) {
  let piles = {};
  let dnd = null;
  let won = false;

  function build() {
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

  let cancelDeal = null;
  function deal() {
    won = false;
    if (cancelDeal) cancelDeal();
    const deck = shuffle(makeDeck(0));
    const order = [];
    for (let i = 0; i < deck.length; i++) {
      const card = deck[i];
      card.faceUp = true;
      const t = piles["T" + (i % 8)];
      pushCard(t, card, boardEl);
      order.push({ pile: t, idx: t.cards.length - 1 });
    }
    // Cards arrive from a notional "deck" spot — pick the first cell's
    // position as a deal origin so the animation comes from the top row.
    const sx = piles.C0.x,
      sy = piles.C0.y;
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
    cancelDeal = staggerSequence(order.length, (i) => {
      animateToSlot(order[i].pile, order[i].idx);
    });
    ctx.history.clear();
  }

  function snapshot() {
    const snap = {};
    for (const [pid, p] of Object.entries(piles)) {
      snap[pid] = p.cards.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp }));
    }
    return snap;
  }

  function restore(snap) {
    for (const p of Object.values(piles)) p.cards = [];
    for (const [pileId, list] of Object.entries(snap)) {
      const p = piles[pileId];
      if (!p) continue;
      for (const c of list) {
        const card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: true };
        p.cards.push(card);
        const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
        if (el) setFaceUp(el, card, true);
      }
    }
    relayoutAll(piles);
  }

  function pushUndo() {
    ctx.history.commit(snapshot());
  }
  function afterMove() {
    ctx.markDirty?.();
    checkWin();
    if (!won) maybeAutoFinish();
  }

  // Returns true if the board can drain to all foundations using only
  // foundation moves (no cross-tableau help required). Brute-force sim.
  function virtualCanFinish() {
    const tabs = [];
    for (let i = 0; i < 8; i++) tabs.push(piles["T" + i].cards.slice());
    const cs = [];
    for (let i = 0; i < 4; i++) cs.push(piles["C" + i].cards.slice());
    const fs = [];
    for (let i = 0; i < 4; i++) fs.push(piles["F" + i].cards.slice());
    const placeOn = (f, card) => {
      if (f.length === 0) return card.rank === 1;
      const t = f[f.length - 1];
      return t.suit === card.suit && t.rank === card.rank - 1;
    };
    let remaining = tabs.reduce((s, t) => s + t.length, 0) + cs.reduce((s, c) => s + c.length, 0);
    while (remaining > 0) {
      let moved = false;
      const tryFrom = (arr) => {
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

  function autoStep() {
    const tryFrom = (pile) => {
      if (!pile.cards.length) return false;
      const top = pile.cards[pile.cards.length - 1];
      for (let j = 0; j < 4; j++) {
        const f = piles["F" + j];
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
    for (let i = 0; i < 8; i++) if (tryFrom(piles["T" + i])) return true;
    for (let i = 0; i < 4; i++) if (tryFrom(piles["C" + i])) return true;
    return false;
  }

  let autoTimer = null;
  function maybeAutoFinish() {
    if (autoTimer) return;
    if (won) return;
    if (!virtualCanFinish()) return;
    const step = () => {
      autoTimer = null;
      if (!autoStep()) {
        checkWin();
        return;
      }
      autoTimer = setTimeout(step, 100);
    };
    step();
  }

  function isWin() {
    for (let i = 0; i < 4; i++) if (piles["F" + i].cards.length !== 13) return false;
    return true;
  }

  function checkWin() {
    if (won || !isWin()) return;
    won = true;
    sfx("win");
    ctx.onWin?.();
    const els = [];
    for (let i = 0; i < 4; i++) {
      const p = piles["F" + i];
      for (let j = p.cards.length - 1; j >= 0; j--) {
        const el = boardEl.querySelector(`.card[data-id="${p.cards[j].id}"]`);
        if (el) els.push(el);
      }
    }
    winWaterfall(boardEl, els);
  }

  function emptyCells() {
    let n = 0;
    for (let i = 0; i < 4; i++) if (piles["C" + i].cards.length === 0) n++;
    return n;
  }

  function emptyTableaus(excludeId = null) {
    let n = 0;
    for (let i = 0; i < 8; i++) {
      const t = piles["T" + i];
      if (t.cards.length === 0 && t.id !== excludeId) n++;
    }
    return n;
  }

  function maxMoveSize(destEmpty) {
    return (1 + emptyCells()) * Math.pow(2, emptyTableaus(destEmpty ? destEmpty : null));
  }

  function canPlaceOnFoundation(card, fpile) {
    const top = topCard(fpile);
    if (!top) return card.rank === 1;
    return top.suit === card.suit && top.rank === card.rank - 1;
  }

  function canPlaceOnTableau(card, tpile) {
    const top = topCard(tpile);
    if (!top) return true;
    return isRed(card) !== isRed(top) && top.rank === card.rank + 1;
  }

  function isValidRun(cards) {
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1],
        b = cards[i];
      if (isRed(a) === isRed(b)) return false;
      if (a.rank !== b.rank + 1) return false;
    }
    return true;
  }

  function canDrag(card, pile, idx) {
    if (pile.type === "foundation") return [card];
    if (pile.type === "cell") return [card];
    if (pile.type === "tableau") {
      const tail = pile.cards.slice(idx);
      if (!isValidRun(tail)) return null;
      return tail;
    }
    return null;
  }

  function canDrop(picks, fromPile, toPile) {
    if (toPile.type === "foundation") {
      if (picks.length !== 1) return false;
      return canPlaceOnFoundation(picks[0], toPile);
    }
    if (toPile.type === "cell") {
      if (picks.length !== 1) return false;
      return toPile.cards.length === 0;
    }
    if (toPile.type === "tableau") {
      if (!canPlaceOnTableau(picks[0], toPile)) return false;
      const destEmpty = toPile.cards.length === 0 ? toPile.id : null;
      return picks.length <= maxMoveSize(destEmpty);
    }
    return false;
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
    Promise.all(moves);
    afterMove();
  }

  function autoFoundationFor(card, fromPile) {
    for (let i = 0; i < 4; i++) {
      const f = piles["F" + i];
      if (f === fromPile) continue;
      if (canPlaceOnFoundation(card, f)) return f;
    }
    return null;
  }

  function firstEmptyCell() {
    for (let i = 0; i < 4; i++) {
      const c = piles["C" + i];
      if (c.cards.length === 0) return c;
    }
    return null;
  }

  function onTap(card, pile, idx) {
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

  build();
  if (ctx.restore && ctx.restore.piles) {
    for (const [pileId, list] of Object.entries(ctx.restore.piles)) {
      const p = piles[pileId];
      if (!p) continue;
      for (const c of list) {
        const card = { id: c.id, suit: c.suit, rank: c.rank, faceUp: true };
        pushCard(p, card, boardEl);
        const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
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
    unmount() {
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
    serialize() {
      return { piles: snapshot() };
    },
    canUndo() {
      return ctx.history.canUndo();
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
