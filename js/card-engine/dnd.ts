// Pointer-based drag & drop between piles. The game tells dnd which
// piles exist; dnd handles pickup, follow-the-cursor, hit-testing, and
// dispatches commit/cancel callbacks back to the game.
//
//   const dnd = makeDnd({
//     board,            // the cards-board element (relative origin)
//     piles,            // { id → pile }
//     canDrag(card, pile, idx),   // returns picks[] or null
//     canDrop(picks, fromPile, toPile),  // returns bool
//     onCommit(picks, fromPile, toPile), // perform state change
//     onTap(card, pile, idx),     // single click without drag
//     onDoubleTap(card, pile, idx),
//   });
//   dnd.attach();
//
// The game is responsible for relayout() after onCommit; dnd only moves
// the visual cards back to the source on cancel.

import { pileFootprintRect } from "./pile.ts";
import { shake } from "./anim.ts";
import { play as sfx } from "./sfx.ts";
import { DndOpts } from "../apps/solitaire/games/types.ts";

const DRAG_THRESHOLD = 4; // px before we treat it as a drag
const DOUBLE_TAP_MS = 280;

export function makeDnd(opts: DndOpts) {
  const { board, getPiles, canDrag, canDrop, onCommit, onTap, onDoubleTap, onStockClick } = opts;

  let dragging: { startX: any; startY: any; isDragging: any; els: any; startRects: any; picks?: any; found?: { pile: unknown; idx: any; card: any; }; pointerId?: any; } = null;
  let lastTapTime = 0;
  let lastTapCardId: null = null;

  function findCardEl(el: { classList: { contains: (arg0: string) => any; }; parentElement: any; }) {
    while (el && el !== board) {
      if (el.classList && el.classList.contains("card")) return el;
      el = el.parentElement;
    }
    return null;
  }

  function findPileEl(el: { classList: { contains: (arg0: string) => any; }; parentElement: any; }) {
    while (el && el !== board) {
      if (el.classList && el.classList.contains("pile")) return el;
      el = el.parentElement;
    }
    return null;
  }

  function lookup(cardEl: { dataset: { id: any; }; }) {
    const piles = getPiles();
    const id = cardEl.dataset.id;
    for (const p of Object.values(piles)) {
      const idx = p.cards.findIndex((c: { id: any; }) => c.id === id);
      if (idx !== -1) return { pile: p, idx, card: p.cards[idx] };
    }
    return null;
  }

  function pickHitPile(clientX: number, clientY: number) {
    const boardRect = board.getBoundingClientRect();
    const x = clientX - boardRect.left;
    const y = clientY - boardRect.top;
    const piles = getPiles();
    let best = null;
    let bestArea = -1;
    for (const p of Object.values(piles)) {
      const r = pileFootprintRect(p);
      if (x < r.left - 12 || x > r.right + 12) continue;
      if (y < r.top - 12 || y > r.bottom + 12) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      // Prefer the pile whose center is closest
      const d = (cx - x) * (cx - x) + (cy - y) * (cy - y);
      if (bestArea < 0 || d < bestArea) {
        bestArea = d;
        best = p;
      }
    }
    return best;
  }

  function onPointerDown(e: { button: number; target: any; clientX: any; clientY: any; pointerId: any; preventDefault: () => void; }) {
    if (e.button !== 0) return;
    const cardEl = findCardEl(e.target);
    if (!cardEl) {
      // Click on empty pile region (e.g. stock click for Klondike, or
      // tableau empty space). Let the game route via onStockClick.
      const pileEl = findPileEl(e.target);
      if (pileEl && onStockClick) {
        const piles = getPiles();
        const p = piles[pileEl.dataset.pileId];
        if (p) onStockClick(p, e);
      }
      return;
    }
    const found = lookup(cardEl);
    if (!found) return;
    const picks = canDrag(found.card, found.pile, found.idx);
    if (!picks || picks.length === 0) {
      // Not draggable but tappable — fall through to click handling.
      attachTapOnly(e, cardEl, found);
      return;
    }
    // Begin a potential drag (no movement yet). If the user releases
    // without moving past the threshold, it's treated as a tap.
    const els = picks.map((c: { id: any; }) => board.querySelector(`.card[data-id="${c.id}"]`)).filter(Boolean);
    const startRects = els.map((el: { style: { left: string; top: string; }; }) => ({
      el,
      x: parseFloat(el.style.left) || 0,
      y: parseFloat(el.style.top) || 0,
    }));
    const startX = e.clientX;
    const startY = e.clientY;
    dragging = {
      picks,
      els,
      startRects,
      found,
      startX,
      startY,
      isDragging: false,
      pointerId: e.pointerId,
    };
    board.setPointerCapture?.(e.pointerId);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    e.preventDefault();
  }

  function attachTapOnly(e: { clientX: any; clientY: any; }, cardEl: { dataset: { id: any; }; }, found: { pile: unknown; idx: any; card: any; }) {
    // Card isn't draggable; we still want to support tap (e.g. Pyramid
    // matches, click-to-foundation auto-place). Listen for pointerup
    // within a small radius and short duration.
    const startX = e.clientX;
    const startY = e.clientY;
    const startedAt = performance.now();
    const id = cardEl.dataset.id;
    const cleanup = () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointermove", mv);
    };
    const mv = (ev: { clientX: number; clientY: number; }) => {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > DRAG_THRESHOLD) cleanup();
    };
    const up = (ev: { clientX: number; clientY: number; }) => {
      cleanup();
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > DRAG_THRESHOLD) return;
      if (performance.now() - startedAt > 600) return;
      handleTap(found, id);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  }

  function handleTap(found: { card: any; pile: any; idx: any; }, id: any) {
    const now = performance.now();
    const isDouble = now - lastTapTime < DOUBLE_TAP_MS && lastTapCardId === id;
    lastTapTime = now;
    lastTapCardId = id;
    if (isDouble && onDoubleTap) onDoubleTap(found.card, found.pile, found.idx);
    else if (onTap) onTap(found.card, found.pile, found.idx);
  }

  function onPointerMove(e: { clientX: number; clientY: number; }) {
    if (!dragging) return;
    const dx = e.clientX - dragging.startX;
    const dy = e.clientY - dragging.startY;
    if (!dragging.isDragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      dragging.isDragging = true;
      // Lift cards to a high z-index so they paint over everything.
      dragging.els.forEach((el: { classList: { add: (arg0: string) => void; }; style: { zIndex: string; }; }) => {
        el.classList.add("dragging");
        el.style.zIndex = "9999";
      });
    }
    dragging.els.forEach((el: { style: { left: string; top: string; }; }, i: string | number) => {
      const r = dragging.startRects[i];
      el.style.left = r.x + dx + "px";
      el.style.top = r.y + dy + "px";
    });
  }

  function onPointerUp(e: { clientX: any; clientY: any; }) {
    if (!dragging) return;
    const wasDragging = dragging.isDragging;
    const ctx = dragging;
    dragging = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);

    ctx.els.forEach((el: { classList: { remove: (arg0: string) => any; }; }) => el.classList.remove("dragging"));

    if (!wasDragging) {
      handleTap(ctx.found, ctx.found.card.id);
      return;
    }

    const target = pickHitPile(e.clientX, e.clientY);
    const ok = target && target !== ctx.found.pile && canDrop(ctx.picks, ctx.found.pile, target);
    if (ok) {
      onCommit(ctx.picks, ctx.found.pile, target);
      sfx("place");
    } else {
      // Snap back: restore original positions.
      ctx.els.forEach((el: { style: { left: string; top: string; }; }, i: string | number) => {
        const r = ctx.startRects[i];
        el.style.left = r.x + "px";
        el.style.top = r.y + "px";
      });
      if (target && target !== ctx.found.pile) {
        // Tried to drop but it wasn't legal.
        sfx("invalid");
        shake(ctx.els[0]);
      }
    }
  }

  function onPointerCancel() {
    if (!dragging) return;
    const ctx = dragging;
    dragging = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    ctx.els.forEach((el: { classList: { remove: (arg0: string) => void; }; style: { left: string; top: string; }; }, i: string | number) => {
      el.classList.remove("dragging");
      const r = ctx.startRects[i];
      el.style.left = r.x + "px";
      el.style.top = r.y + "px";
    });
  }

  return {
    attach() {
      board.addEventListener("pointerdown", onPointerDown);
    },
    detach() {
      board.removeEventListener("pointerdown", onPointerDown);
    },
  };
}
