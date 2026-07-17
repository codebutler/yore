// A Pile owns a logical stack of cards plus the DOM container that
// positions them. Cards inside a pile are absolutely positioned with the
// pile providing the relative origin and a fanning offset.
//
// Types:
//   stock      — face-down draw pile (no fan)
//   waste      — face-up draw output, optional small fan
//   tableau    — vertical fanning column
//   foundation — single-card slot (top card visible)
//   cell       — FreeCell single-card slot
//   pyramid    — single-card slot inside the Pyramid layout
//
// The pile owns rendering for its own cards (relayout()). Games call
// pile.push(), pile.pop(), pile.moveTo(otherPile, count) and then
// pile.relayout() to commit positions.

import { CARD_W, CARD_H, makeCardEl } from "./card-el.ts";
import { moveTo } from "./anim.ts";
import type { Pile, Card } from "./types.ts";

export const PILE_TYPES = [
  "stock",
  "waste",
  "tableau",
  "foundation",
  "cell",
  "pyramid",
  "hand",
  "trick",
];

const DEFAULT_FAN: Record<string, number> = {
  stock: 0,
  waste: 0,
  tableau: 22,
  foundation: 0,
  cell: 0,
  pyramid: 0,
  hand: 18,
  trick: 0,
};
// Reduced fan for face-down cards (Klondike piles dealt face-down) so a
// 7-card column doesn't take up the whole window.
const DOWN_FAN = 8;

type MakePileOpts = {
  id: string;
  type: string;
  x: number;
  y: number;
  fan?: number;
  fanX?: number;
  accept?: (card: Card, pile: Pile, idx: number) => boolean;
  onClick?: ((card: Card, pile: Pile, idx: number) => void) | null;
  onDoubleClick?: ((card: Card, pile: Pile, idx: number) => void) | null;
  label?: string;
  labelIcon?: string;
};

export function makePile(opts: MakePileOpts): Pile {
  const {
    id,
    type,
    x,
    y,
    fan = DEFAULT_FAN[type] ?? 0,
    fanX = 0,
    accept = () => false,
    onClick = null,
    onDoubleClick = null,
    label = "",
    labelIcon = "",
  } = opts;
  const el = document.createElement("div");
  el.className = "pile pile-" + type;
  el.dataset.pileId = id;
  el.style.position = "absolute";
  el.style.left = x + "px";
  el.style.top = y + "px";
  el.style.width = CARD_W + "px";
  el.style.height = CARD_H + "px";
  if (label || labelIcon) {
    const lbl = document.createElement("div");
    lbl.className = "pile-label";
    if (labelIcon) {
      const ic = document.createElement("span");
      ic.className = "px-icon " + labelIcon;
      lbl.appendChild(ic);
    } else {
      lbl.textContent = label;
    }
    el.appendChild(lbl);
  }
  return {
    id,
    type,
    el,
    fan,
    fanX,
    accept,
    onClick,
    onDoubleClick,
    cards: [],
    x,
    y,
  } as Pile;
}

// Append a card to this pile (logically + visually). The card element is
// created lazily here if not already present. Caller is responsible for
// calling relayout() once after a batch of moves.
export function pushCard(pile: Pile, card: Card, board: HTMLElement) {
  pile.cards.push(card);
  let el = cardElById(board, card.id);
  if (!el) {
    el = makeCardEl(card);
    board.appendChild(el);
  }
  el.dataset.pile = pile.id;
}

export function popCard(pile: Pile) {
  return pile.cards.pop();
}

export function topCard(pile: Pile) {
  return pile.cards.length ? pile.cards[pile.cards.length - 1] : null;
}

export function cardElById(root: HTMLElement, id: string): HTMLElement | null {
  return root.querySelector(`.card[data-id="${id}"]`) as HTMLElement | null;
}

// Effective fan for a pile. When pile.maxHeight is set (Spider's tall
// tableau columns), we compress the fan so the column still fits in the
// board. Otherwise the natural pile.fan applies.
function effectiveFan(pile: Pile) {
  if (!pile.maxHeight || pile.cards.length <= 1 || pile.fan <= 0) return pile.fan;
  const natural = (pile.cards.length - 1) * pile.fan + CARD_H;
  if (natural <= pile.maxHeight) return pile.fan;
  return Math.max(4, (pile.maxHeight - CARD_H) / (pile.cards.length - 1));
}

// Compute the (x,y) where a card at index i in this pile should sit on
// the board. Useful for animating cards into place.
export function pileSlotPos(pile: Pile, index: number, _faceUp = true) {
  let dy = 0,
    dx = 0;
  if (pile.fan !== 0 || pile.fanX !== 0) {
    const fan = effectiveFan(pile);
    for (let i = 0; i < index; i++) {
      const c = pile.cards[i];
      const up = c ? c.faceUp : true;
      dy += up ? fan : Math.min(fan, DOWN_FAN);
      dx += pile.fanX;
    }
  }
  return { x: pile.x + dx, y: pile.y + dy };
}

// Reposition every card in this pile to its computed slot. Called after
// state changes; uses transform so animations can read FLIP deltas.
export function relayout(pile: Pile) {
  // Card elements are siblings of pile.el on the board, which lives inside
  // the app's shadow root — an unscoped document.querySelector can't see
  // them (issue #603), so resolve through the pile's own parent.
  const board = pile.el.parentElement;
  if (!board) return;
  for (let i = 0; i < pile.cards.length; i++) {
    const card = pile.cards[i];
    const el = cardElById(board, card.id) as HTMLElement | null;
    if (!el) continue;
    const { x, y } = pileSlotPos(pile, i, card.faceUp);
    el.style.left = x + "px";
    el.style.top = y + "px";
    el.style.zIndex = String(100 + i);
    el.dataset.pile = pile.id;
  }
}

export function relayoutAll(piles: Record<string, Pile>) {
  for (const p of Object.values(piles)) relayout(p);
}

// Animate a single card to its current slot in `pile`. Reads the
// element's existing style.left/top as the start position (FLIP), sets
// the new left/top, and animates a translate to zero. Use after moving
// a card into a new pile and BEFORE calling relayout on that pile —
// relayout would clobber the old position needed by moveTo.
export function animateToSlot(pile: Pile, index: number, ms: number) {
  const card = pile.cards[index];
  if (!card) return Promise.resolve();
  const board = pile.el.parentElement;
  const el = board ? (cardElById(board, card.id) as HTMLElement | null) : null;
  if (!el) return Promise.resolve();
  const { x, y } = pileSlotPos(pile, index, card.faceUp);
  el.dataset.pile = pile.id;
  el.style.zIndex = String(100 + index);
  return moveTo(el, x, y, ms);
}

// Bounding rect of where the *next* card (index = cards.length) would
// land. Used by dnd hit-testing — a drop is valid if the cursor is inside
// a small target rect around the next slot.
export function nextSlotRect(pile: Pile) {
  const { x, y } = pileSlotPos(pile, pile.cards.length, true);
  return { left: x, top: y, right: x + CARD_W, bottom: y + CARD_H };
}

// Bounding rect of the pile's footprint *including* any fanned cards.
// Drop hit-testing for tableau columns uses this so dropping anywhere on
// a long column lands the card at the bottom.
export function pileFootprintRect(pile: Pile) {
  if (pile.cards.length === 0) return nextSlotRect(pile);
  const last = pileSlotPos(pile, pile.cards.length - 1, true);
  return {
    left: pile.x,
    top: pile.y,
    right: pile.x + CARD_W + Math.max(0, pile.fanX * pile.cards.length),
    bottom: last.y + CARD_H,
  };
}
