// DOM factory for a single card. Returns a <div class="card"> that the
// games position absolutely inside their pile containers. The element's
// dataset carries the card identity so anim.js / dnd.js can find it by id
// after re-renders.

import { Card } from "../apps/solitaire/games/types.ts";
import { Card } from "../apps/solitaire/games/types.ts";
import { isRed, rankLabel } from "./deck.ts";

export const CARD_W = 60;
export const CARD_H = 84;

export function makeCardEl(card: Card) {
  const el = document.createElement("div");
  el.className = "card" + (isRed(card) ? " red" : " black") + (card.faceUp ? "" : " down");
  el.dataset.id = card.id;
  el.dataset.suit = card.suit;
  el.dataset.rank = card.rank;
  el.style.width = CARD_W + "px";
  el.style.height = CARD_H + "px";
  renderFace(el, card);
  return el;
}

function renderFace(el: HTMLDivElement, card: { faceUp: any; rank: any; suit: string; }) {
  el.replaceChildren();
  if (!card.faceUp) {
    const back = document.createElement("div");
    back.className = "card-back";
    el.appendChild(back);
    return;
  }
  const label = rankLabel(card.rank);
  const tl = document.createElement("div");
  tl.className = "card-corner tl";
  tl.textContent = label + "\n" + card.suit;
  const pip = document.createElement("div");
  pip.className = "card-pip";
  pip.textContent = card.suit;
  const br = document.createElement("div");
  br.className = "card-corner br";
  br.textContent = label + "\n" + card.suit;
  el.appendChild(tl);
  el.appendChild(pip);
  el.appendChild(br);
}

// Re-render an existing element when its card flips (faceUp toggled).
// Mutates in place — preserves the same element reference, which matters
// because dnd.js may already be holding it.
export function setFaceUp(el: HTMLElement, card: Card, faceUp: boolean) {
  card.faceUp = faceUp;
  el.classList.toggle("down", !faceUp);
  renderFace(el, card);
}
