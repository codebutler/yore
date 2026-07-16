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
// DOM-typed driver (`.claude/rules/gui-apps.md`'s `.hostEl()` seam): checked
// with the real `dom` lib by tsconfig.drivers.json, zero `any`. See
// `./types.ts` for the shared card-engine seam + GameCtx/GameHandle
// vocabulary (also used by klondike/freecell/spider.ts). Pyramid is the one
// variant that doesn't use card-engine's pile.js — its slots/stock/waste are
// plain arrays with hand-managed positioning, so this file only needs the
// Card/CardBase/GameCtx shapes plus makeCardEl/setFaceUp/anim helpers.

import {
  makeDeck,
  shuffle,
  makeCardEl,
  setFaceUp,
  CARD_W,
  CARD_H,
  moveTo,
  winWaterfall,
  fadeOut,
  staggerSequence,
  sfx,
  type Card,
  type CardBase,
  type GameCtx,
} from "./types.ts";

const ROWS = 7;
const SPACING_X = CARD_W + 6;
const SPACING_Y = Math.floor(CARD_H * 0.36);
const PYR_W = ROWS * SPACING_X;
const PYR_H = ROWS * SPACING_Y + CARD_H;

export const MIN_W = Math.max(560, PYR_W + 40);
export const MIN_H = PYR_H + CARD_H + 60;

export const id = "pyramid";
export const label = "Pyramid";

type Slot = Card | null;

interface PyramidSnapshot {
  slots: (CardBase | null)[][];
  stock: CardBase[];
  waste: CardBase[];
}
function isPyramidSaved(x: unknown): x is PyramidSnapshot {
  return typeof x === "object" && x !== null && "slots" in x;
}

type PyrRef = { kind: "pyr"; row: number; col: number; card: Card } | { kind: "waste"; card: Card };

export function mount(boardEl: HTMLElement, ctx: GameCtx) {
  // 2D array slots[row][col]; each entry is a card or null
  let slots: Slot[][] = [];
  let stock: Card[] = []; // top of stack at end
  let waste: Card[] = []; // top of stack at end
  let selectedId: string | null = null;
  let pointerHandler: ((e: PointerEvent) => void) | null = null;
  let stockEl: HTMLDivElement;
  let wasteEl: HTMLDivElement;
  let statusEl: HTMLDivElement;
  let won = false;
  let lost = false;

  function pyramidStartX(): number {
    // center the bottom row
    return (boardEl.clientWidth - PYR_W) / 2 + SPACING_X / 2;
  }

  function slotPos(row: number, col: number): { x: number; y: number } {
    const startX = pyramidStartX();
    const x = startX + col * SPACING_X - row * (SPACING_X / 2);
    const y = 30 + row * SPACING_Y;
    return { x, y };
  }

  function build(): void {
    boardEl.replaceChildren();
    slots = [];
    for (let r = 0; r < ROWS; r++) slots.push(Array.from<Slot>({ length: r + 1 }).fill(null));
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
    stockIcon.className = "px-icon px-reload";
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

  function positionStockWaste(): void {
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

  let cancelDeal: (() => void) | null = null;
  function deal(): void {
    won = false;
    lost = false;
    selectedId = null;
    if (cancelDeal) cancelDeal();
    const deck = shuffle(makeDeck(0));
    const dealOrder: { r: number; c: number; id: string }[] = []; // for animation
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = deck.pop() as Card;
        card.faceUp = true;
        const row = slots[r] as Slot[];
        row[c] = card;
        const el = makeCardEl(card);
        boardEl.appendChild(el);
        dealOrder.push({ r, c, id: card.id });
      }
    }
    while (deck.length) {
      const card = deck.pop() as Card;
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
      const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${d.id}"]`);
      if (el) {
        el.style.left = sx + "px";
        el.style.top = sy + "px";
        el.style.zIndex = "999";
      }
    }
    sfx("deal");
    cancelDeal = staggerSequence(dealOrder.length, (i) => {
      const d = dealOrder[i];
      if (!d) return;
      const row = slots[d.r] as Slot[];
      const card = row[d.c];
      if (!card) return;
      const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${card.id}"]`);
      if (!el) return;
      const { x, y } = slotPos(d.r, d.c);
      el.style.zIndex = String(100 + d.r * 10 + d.c);
      moveTo(el, x, y);
    });
    ctx.history.clear();
  }

  function isUncovered(row: number, col: number): boolean {
    const r = slots[row] as Slot[];
    if (row === ROWS - 1) return r[col] != null;
    if (!r[col]) return false;
    const nextRow = slots[row + 1] as Slot[];
    const left = nextRow[col];
    const right = nextRow[col + 1];
    return !left && !right;
  }

  function relayoutAll(): void {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = (slots[r] as Slot[])[c];
        if (!card) continue;
        const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${card.id}"]`);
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
      const c = stock[i] as Card;
      const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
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
      const c = waste[i] as Card;
      const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${c.id}"]`);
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

  function pyramidEmpty(): boolean {
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c <= r; c++) if ((slots[r] as Slot[])[c]) return false;
    return true;
  }

  function findById(id: string): PyrRef | null {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = (slots[r] as Slot[])[c];
        if (card && card.id === id) return { kind: "pyr", row: r, col: c, card };
      }
    }
    const top = waste[waste.length - 1];
    if (waste.length && top && top.id === id) {
      return { kind: "waste", card: top };
    }
    return null;
  }

  function removeRef(ref: PyrRef): void {
    if (ref.kind === "pyr") (slots[ref.row] as Slot[])[ref.col] = null;
    else if (ref.kind === "waste") waste.pop();
    const el = boardEl.querySelector<HTMLElement>(`.card[data-id="${ref.card.id}"]`);
    if (el) fadeOut(el).then(() => el.remove());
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
    for (const el of boardEl.querySelectorAll(".card")) el.remove();
    slots = snap.slots.map((row) =>
      row.map((c) => (c ? { id: c.id, suit: c.suit, rank: c.rank, faceUp: true } : null)),
    );
    stock = snap.stock.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: false }));
    waste = snap.waste.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: true }));
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c <= r; c++) {
        const card = (slots[r] as Slot[])[c];
        if (!card) continue;
        const el = makeCardEl(card);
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
    relayoutAll();
    afterMove();
    return true;
  }

  function removeKing(ref: PyrRef): boolean {
    if (ref.card.rank !== 13) return false;
    pushUndo();
    removeRef(ref);
    selectedId = null;
    sfx("place");
    relayoutAll();
    afterMove();
    return true;
  }

  function onCardClick(id: string): void {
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
    relayoutAll();
    afterMove();
  }

  function hasLegalMove(): boolean {
    // Collect selectable cards
    const refs: PyrRef[] = [];
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c <= r; c++) {
        const card = (slots[r] as Slot[])[c];
        if (card && isUncovered(r, c)) refs.push({ kind: "pyr", row: r, col: c, card });
      }
    const top = waste[waste.length - 1];
    if (waste.length && top) refs.push({ kind: "waste", card: top });
    // King = always a move
    if (refs.some((r) => r.card.rank === 13)) return true;
    // Any pair?
    for (let i = 0; i < refs.length; i++) {
      for (let j = i + 1; j < refs.length; j++) {
        if ((refs[i] as PyrRef).card.rank + (refs[j] as PyrRef).card.rank === 13) return true;
      }
    }
    return false;
  }

  function checkEnd(): void {
    if (pyramidEmpty()) {
      won = true;
      sfx("win");
      ctx.onWin?.();
      const els = [...boardEl.querySelectorAll<HTMLElement>(".card")];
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

  function updateStatus(): void {
    if (!statusEl) return;
    if (won) statusEl.textContent = "You win!";
    else if (lost) statusEl.textContent = "No legal moves — deal again?";
    else statusEl.textContent = "";
  }

  function attachHandler(): void {
    pointerHandler = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && stockEl.contains(target)) {
        onStockClick();
        return;
      }
      let el: Node | null = target;
      while (el && el !== boardEl) {
        if (el instanceof HTMLElement && el.classList.contains("card")) {
          if (el.dataset.pile === "stock") {
            onStockClick();
            return;
          }
          if (el.dataset.id) onCardClick(el.dataset.id);
          return;
        }
        el = el.parentElement;
      }
    };
    boardEl.addEventListener("pointerdown", pointerHandler);
  }

  function detachHandler(): void {
    if (pointerHandler) boardEl.removeEventListener("pointerdown", pointerHandler);
    pointerHandler = null;
  }

  function newGame(): void {
    won = false;
    lost = false;
    boardEl.replaceChildren();
    build();
    deal();
    sfx("deal");
    relayoutAll();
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

  build();
  if (isPyramidSaved(ctx.restore)) {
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
    unmount(): void {
      if (cancelDeal) cancelDeal();
      detachHandler();
      window.removeEventListener("resize", positionStockWaste);
      boardEl.replaceChildren();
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
