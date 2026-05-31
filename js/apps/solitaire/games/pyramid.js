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

import { makeDeck, shuffle } from "../../../card-engine/deck.js";
import { makeCardEl, setFaceUp, CARD_W, CARD_H } from "../../../card-engine/card-el.js";
import { play as sfx } from "../../../card-engine/sfx.js";
import { moveTo, winWaterfall, fadeOut, staggerSequence } from "../../../card-engine/anim.js";
import { applyIconMaskStyle } from "../../../lib/pc-ui-recipes/icon.js";

const ROWS = 7;
const SPACING_X = CARD_W + 6;
const SPACING_Y = Math.floor(CARD_H * 0.36);
const PYR_W = ROWS * SPACING_X;
const PYR_H = ROWS * SPACING_Y + CARD_H;

export const MIN_W = Math.max(560, PYR_W + 40);
export const MIN_H = PYR_H + CARD_H + 60;

export const id = "pyramid";
export const label = "Pyramid";

export function mount(boardEl, ctx) {
  // 2D array slots[row][col]; each entry is a card or null
  let slots = [];
  let stock = []; // top of stack at end
  let waste = []; // top of stack at end
  let selectedId = null;
  let pointerHandler = null;
  let stockEl = null;
  let wasteEl = null;
  let statusEl = null;
  let won = false;
  let lost = false;

  function pyramidStartX() {
    // center the bottom row
    return (boardEl.clientWidth - PYR_W) / 2 + SPACING_X / 2;
  }

  function slotPos(row, col) {
    const startX = pyramidStartX();
    const x = startX + col * SPACING_X - row * (SPACING_X / 2);
    const y = 30 + row * SPACING_Y;
    return { x, y };
  }

  function build() {
    boardEl.replaceChildren();
    slots = [];
    for (let r = 0; r < ROWS; r++) slots.push(Array.from({ length: r + 1 }).fill(null));
    stock = [];
    waste = [];
    selectedId = null;

    stockEl = document.createElement("div");
    stockEl.className = "pile pile-stock";
    stockEl.style.position = "absolute";
    stockEl.style.width = CARD_W + "px";
    stockEl.style.height = CARD_H + "px";
    const stockLabel = document.createElement("div");
    stockLabel.className = "pile-label";
    const stockIcon = document.createElement("span");
    applyIconMaskStyle(stockIcon, "reload");
    stockLabel.appendChild(stockIcon);
    stockEl.appendChild(stockLabel);
    boardEl.appendChild(stockEl);

    wasteEl = document.createElement("div");
    wasteEl.className = "pile pile-waste";
    wasteEl.style.position = "absolute";
    wasteEl.style.width = CARD_W + "px";
    wasteEl.style.height = CARD_H + "px";
    boardEl.appendChild(wasteEl);

    statusEl = document.createElement("div");
    statusEl.className = "pyramid-status";
    boardEl.appendChild(statusEl);

    positionStockWaste();
    window.addEventListener("resize", positionStockWaste);
  }

  function positionStockWaste() {
    const cx = boardEl.clientWidth / 2;
    const y = PYR_H + 30;
    stockEl.style.left = cx - SPACING_X + "px";
    stockEl.style.top = y + "px";
    wasteEl.style.left = cx + 6 + "px";
    wasteEl.style.top = y + "px";
    statusEl.style.position = "absolute";
    statusEl.style.left = "0";
    statusEl.style.right = "0";
    statusEl.style.bottom = "6px";
    statusEl.style.textAlign = "center";
    relayoutAll();
  }

  let cancelDeal = null;
  function deal() {
    won = false;
    lost = false;
    selectedId = null;
    if (cancelDeal) cancelDeal();
    const deck = shuffle(makeDeck(0));
    const dealOrder = []; // { row, col } for animation
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = deck.pop();
        card.faceUp = true;
        slots[r][c] = card;
        const el = makeCardEl(card);
        boardEl.appendChild(el);
        dealOrder.push({ r, c, id: card.id });
      }
    }
    while (deck.length) {
      const card = deck.pop();
      card.faceUp = false;
      stock.push(card);
      const el = makeCardEl(card);
      el.dataset.pile = "stock";
      boardEl.appendChild(el);
    }
    // Park pyramid cards at the stock position. Use the stock element's
    // computed offset relative to boardEl. stockEl may not yet have its
    // final position at first paint, so fall back to a safe centered
    // origin if the rect is zero.
    relayoutAll();
    const boardRect = boardEl.getBoundingClientRect();
    const stockRect = stockEl.getBoundingClientRect();
    const sx = stockRect.width ? stockRect.left - boardRect.left : boardEl.clientWidth / 2 - 30;
    const sy = stockRect.height ? stockRect.top - boardRect.top : PYR_H + 30;
    for (const d of dealOrder) {
      const el = boardEl.querySelector(`.card[data-id="${d.id}"]`);
      if (el) {
        el.style.left = sx + "px";
        el.style.top = sy + "px";
        el.style.zIndex = "999";
      }
    }
    sfx("deal");
    cancelDeal = staggerSequence(dealOrder.length, (i) => {
      const d = dealOrder[i];
      const card = slots[d.r][d.c];
      if (!card) return;
      const el = boardEl.querySelector(`.card[data-id="${card.id}"]`);
      if (!el) return;
      const { x, y } = slotPos(d.r, d.c);
      el.style.zIndex = String(100 + d.r * 10 + d.c);
      moveTo(el, x, y);
    });
    ctx.history.clear();
  }

  function isUncovered(row, col) {
    if (row === ROWS - 1) return slots[row][col] != null;
    if (!slots[row][col]) return false;
    const left = slots[row + 1][col];
    const right = slots[row + 1][col + 1];
    return !left && !right;
  }

  function relayoutAll() {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = slots[r][c];
        if (!card) continue;
        const el = boardEl.querySelector(`.card[data-id="${card.id}"]`);
        if (!el) continue;
        const { x, y } = slotPos(r, c);
        el.style.position = "absolute";
        el.style.left = x + "px";
        el.style.top = y + "px";
        el.style.zIndex = String(100 + r * 10 + c);
        el.classList.toggle("covered", !isUncovered(r, c));
        el.classList.toggle("selected", card.id === selectedId);
      }
    }
    // stock: pile up at stockEl position
    const stockRect = stockEl.getBoundingClientRect();
    const boardRect = boardEl.getBoundingClientRect();
    const sx = stockRect.left - boardRect.left;
    const sy = stockRect.top - boardRect.top;
    for (let i = 0; i < stock.length; i++) {
      const c = stock[i];
      const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
      if (!el) continue;
      el.style.position = "absolute";
      el.style.left = sx + "px";
      el.style.top = sy + "px";
      el.style.zIndex = String(50 + i);
      el.classList.remove("covered", "selected");
      setFaceUp(el, c, false);
    }
    // waste
    const wasteRect = wasteEl.getBoundingClientRect();
    const wx = wasteRect.left - boardRect.left;
    const wy = wasteRect.top - boardRect.top;
    for (let i = 0; i < waste.length; i++) {
      const c = waste[i];
      const el = boardEl.querySelector(`.card[data-id="${c.id}"]`);
      if (!el) continue;
      el.style.position = "absolute";
      el.style.left = wx + "px";
      el.style.top = wy + "px";
      el.style.zIndex = String(50 + i);
      el.classList.toggle("selected", c.id === selectedId);
      setFaceUp(el, c, true);
    }
    updateStatus();
  }

  function pyramidEmpty() {
    for (let r = 0; r < ROWS; r++) for (let c = 0; c <= r; c++) if (slots[r][c]) return false;
    return true;
  }

  function findById(id) {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        if (slots[r][c] && slots[r][c].id === id)
          return { kind: "pyr", row: r, col: c, card: slots[r][c] };
      }
    }
    if (waste.length && waste[waste.length - 1].id === id) {
      return { kind: "waste", card: waste[waste.length - 1] };
    }
    return null;
  }

  function removeRef(ref) {
    if (ref.kind === "pyr") slots[ref.row][ref.col] = null;
    else if (ref.kind === "waste") waste.pop();
    const el = boardEl.querySelector(`.card[data-id="${ref.card.id}"]`);
    if (el) fadeOut(el).then(() => el.remove());
  }

  function isSelectable(ref) {
    if (ref.kind === "waste") return true;
    return isUncovered(ref.row, ref.col);
  }

  function snapshot() {
    return {
      slots: slots.map((row) =>
        row.map((c) => (c ? { id: c.id, suit: c.suit, rank: c.rank } : null)),
      ),
      stock: stock.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank })),
      waste: waste.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank })),
    };
  }

  function restore(snap) {
    for (const el of boardEl.querySelectorAll(".card")) el.remove();
    slots = snap.slots.map((row) =>
      row.map((c) => (c ? { id: c.id, suit: c.suit, rank: c.rank, faceUp: true } : null)),
    );
    stock = snap.stock.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: false }));
    waste = snap.waste.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: true }));
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        if (!slots[r][c]) continue;
        const el = makeCardEl(slots[r][c]);
        boardEl.appendChild(el);
      }
    }
    for (const c of stock) {
      const el = makeCardEl(c);
      el.dataset.pile = "stock";
      boardEl.appendChild(el);
    }
    for (const c of waste) {
      const el = makeCardEl(c);
      boardEl.appendChild(el);
    }
    selectedId = null;
    relayoutAll();
  }

  function pushUndo() {
    ctx.history.commit(snapshot());
  }
  function afterMove() {
    ctx.markDirty?.();
    checkEnd();
  }

  function tryPair(refA, refB) {
    const sum = refA.card.rank + refB.card.rank;
    if (sum !== 13) return false;
    if (refA.card.rank === 13 || refB.card.rank === 13) return false;
    pushUndo();
    removeRef(refA);
    removeRef(refB);
    selectedId = null;
    sfx("place");
    relayoutAll();
    afterMove();
    return true;
  }

  function removeKing(ref) {
    if (ref.card.rank !== 13) return false;
    pushUndo();
    removeRef(ref);
    selectedId = null;
    sfx("place");
    relayoutAll();
    afterMove();
    return true;
  }

  function onCardClick(id) {
    const ref = findById(id);
    if (!ref) return;
    if (!isSelectable(ref)) return;
    if (ref.card.rank === 13) {
      removeKing(ref);
      return;
    }
    if (selectedId === null) {
      selectedId = id;
      relayoutAll();
      return;
    }
    if (selectedId === id) {
      selectedId = null;
      relayoutAll();
      return;
    }
    const refA = findById(selectedId);
    if (!refA || !isSelectable(refA)) {
      selectedId = id;
      relayoutAll();
      return;
    }
    if (!tryPair(refA, ref)) {
      // Invalid pair — select the new card instead
      selectedId = id;
      sfx("invalid");
      relayoutAll();
    }
  }

  function onStockClick() {
    if (stock.length === 0) {
      sfx("invalid");
      return;
    }
    pushUndo();
    const c = stock.pop();
    c.faceUp = true;
    waste.push(c);
    sfx("flip");
    relayoutAll();
    afterMove();
  }

  function hasLegalMove() {
    // Collect selectable cards
    const refs = [];
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c <= r; c++)
        if (slots[r][c] && isUncovered(r, c))
          refs.push({ kind: "pyr", row: r, col: c, card: slots[r][c] });
    if (waste.length) refs.push({ kind: "waste", card: waste[waste.length - 1] });
    // King = always a move
    if (refs.some((r) => r.card.rank === 13)) return true;
    // Any pair?
    for (let i = 0; i < refs.length; i++) {
      for (let j = i + 1; j < refs.length; j++) {
        if (refs[i].card.rank + refs[j].card.rank === 13) return true;
      }
    }
    return false;
  }

  function checkEnd() {
    if (pyramidEmpty()) {
      won = true;
      sfx("win");
      ctx.onWin?.();
      const els = [...boardEl.querySelectorAll(".card")];
      winWaterfall(boardEl, els);
      return;
    }
    if (stock.length === 0 && !hasLegalMove()) {
      lost = true;
      sfx("invalid");
      ctx.onLose?.();
      updateStatus();
    }
  }

  function updateStatus() {
    if (!statusEl) return;
    if (won) statusEl.textContent = "You win!";
    else if (lost) statusEl.textContent = "No legal moves — deal again?";
    else statusEl.textContent = "";
  }

  function attachHandler() {
    pointerHandler = (e) => {
      if (stockEl.contains(e.target)) {
        onStockClick();
        return;
      }
      let el = e.target;
      while (el && el !== boardEl) {
        if (el.classList && el.classList.contains("card")) {
          if (el.dataset.pile === "stock") {
            onStockClick();
            return;
          }
          onCardClick(el.dataset.id);
          return;
        }
        el = el.parentElement;
      }
    };
    boardEl.addEventListener("pointerdown", pointerHandler);
  }

  function detachHandler() {
    if (pointerHandler) boardEl.removeEventListener("pointerdown", pointerHandler);
    pointerHandler = null;
  }

  function newGame() {
    won = false;
    lost = false;
    boardEl.replaceChildren();
    build();
    deal();
    sfx("deal");
    relayoutAll();
    ctx.markDirty?.();
  }

  function undo() {
    const snap = ctx.history.undo();
    if (!snap) return false;
    restore(snap);
    won = false;
    lost = false;
    ctx.markDirty?.();
    return true;
  }

  build();
  if (ctx.restore && ctx.restore.slots) {
    restore(ctx.restore);
  } else {
    deal();
  }
  attachHandler();
  // Wait for layout to settle so stockEl.getBoundingClientRect() returns
  // real coordinates. Double-rAF is the simplest reliable hook: first
  // rAF schedules right before the next paint, second runs after layout
  // has been computed for that frame.
  requestAnimationFrame(() => requestAnimationFrame(positionStockWaste));

  return {
    id,
    label,
    unmount() {
      if (cancelDeal) cancelDeal();
      detachHandler();
      window.removeEventListener("resize", positionStockWaste);
      boardEl.replaceChildren();
    },
    newGame,
    undo,
    serialize() {
      return snapshot();
    },
    canUndo() {
      return ctx.history.canUndo();
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
