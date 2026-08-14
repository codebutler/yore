// CardTable — the toolkit widget for card games (#627 Phase 4, issue #864).
// One widget owns the whole retained card scene: pile containers, card faces,
// the pointer-capture drag between piles, and the FLIP/deal/flip/waterfall
// animations — everything js/card-engine's DOM half (card-el/pile/dnd/anim)
// used to do, absorbed here so the card apps (solitaire's four variants,
// hearts) are DOM-free rule modules over typed value events.
//
// Contract (epic #627 decision 5 — no DOM event type crosses upward):
//   - Rules go IN as pure predicates over ids: `canDrag(tap) → CardId[]|null`,
//     `canDrop(cards, from, to) → boolean`.
//   - Gestures come OUT as value events: `onMove({cards, from, to})` for a
//     committed drop, `onTap`/`onDoubleTap` (release-based, solitaire),
//     `onPress` (pointerdown-based, hearts/pyramid), `onPileTap` (a press on
//     an empty pile's frame — stock clicks).
//   - The widget holds the authoritative pile-contents model; games read it
//     through `cardsIn`/`topCardOf`/`card`/`snapshot` (snapshot returns the
//     exact `Record<PileId, CardSpec[]>` shape the games have always
//     persisted) and mutate it through commands (`place`, `moveCards`,
//     `flip`, `removeCards`, `dealAnimate`, …). On a legal drop the widget
//     does NOT self-mutate: it emits `onMove` and the game commits via
//     `moveCards` (its undo snapshot must capture the pre-move state first).
//   - Widget children are allowed and survive board rebuilds: overlays
//     (hearts' pass button/score/match-over panels) mount via `.child()` and
//     position absolutely in board coordinates; `setPiles`/`clearCards` only
//     ever remove the widget's OWN pile/card elements.
//
// The drag feel is the old dnd.ts verbatim: 4px threshold before a press
// becomes a drag, 280ms double-tap window, 12px drop margin with
// closest-center pile selection (card-table-geom.ts), snap-back + shake +
// "invalid" cue on an illegal drop, "place" cue on a legal one. Animation
// timing/easing constants are the old anim.ts verbatim; all motion respects
// prefers-reduced-motion through the toolkit's central gate.

import { createEl, type El, type PointerSample, type PointerStreamCtl } from "../platform/dom.ts";
import { prefersReducedMotion, Widget } from "./toolkit.ts";
import {
  CARD_H,
  CARD_W,
  DEFAULT_FAN,
  isRedSuit,
  pickHitPile,
  pileSlotPos,
  rankLabel,
  type CardId,
  type CardMove,
  type CardSpec,
  type CardTap,
  type PileId,
  type PileSpec,
  type PileType,
  type Suit,
} from "./card-table-geom.ts";

export type {
  CardId,
  CardMove,
  CardSpec,
  CardTap,
  PileId,
  PileSpec,
  PileType,
  Suit,
} from "./card-table-geom.ts";
export { BOARD_PAD, CARD_H, CARD_W, pyramidSlotPos, SUITS } from "./card-table-geom.ts";
export type { PyramidLayout } from "./card-table-geom.ts";

// ── timing (the old anim.ts constants, verbatim) ────────────────────────
export const DEAL_STAGGER_MS = 35;
export const FLIP_MS = 180;
export const MOVE_MS = 200;
const MOVE_EASING = "cubic-bezier(0.22, 0.61, 0.36, 1)";

/** Per-card presentation states the games toggle by id. Class names match the
 *  pre-widget sheets: `selected` (pyramid's pending pair), `covered`
 *  (pyramid's unreachable cards), `raised` (hearts' pass-selection lift — the
 *  old `.hearts-selected`), `dragging` (widget-internal, but exposed for
 *  completeness). */
export type CardState = "selected" | "covered" | "raised" | "dragging";

export type CardSoundCue = "place" | "invalid";

interface TCard {
  id: CardId;
  suit: Suit;
  rank: number;
  faceUp: boolean;
  el: El;
  /** Current style position (the FLIP "from" the old code re-read via
   *  `parseFloat(el.style.left)`) — every style write goes through
   *  `setCardPos` so this never drifts. */
  x: number;
  y: number;
  pileId: PileId | null;
}

interface TPile {
  id: PileId;
  type: PileType;
  x: number;
  y: number;
  fan: number;
  fanX: number;
  maxHeight?: number;
  zBase: number;
  el: El;
  cards: TCard[];
}

const DRAG_THRESHOLD = 4; // px before we treat a press as a drag
const DOUBLE_TAP_MS = 280;

// The former solitaire-window/hearts-window board sheets, merged (they were
// ~verbatim copies) and scoped under the widget class. The hardcoded card-face
// colors + the @media dark block ship as-is from the classic sheets — card
// faces are the one deliberate non-token surface (a playing card is white).
// Hearts' `.hearts-selected` is renamed `.raised`; the status line merges
// `.hearts-status`/`.pyramid-status` (identical text styling, both bottom-
// center). The felt background is NOT here — hearts paints it via `.bg()`,
// solitaire's lives on its Window.
const CARD_TABLE_CSS = `
.yore-cardtable .pile {
  position: absolute;
  box-sizing: border-box;
  border: 1px dashed rgb(var(--c-accent) / 0.35);
  border-radius: 4px;
  background: rgb(var(--c-accent) / 0.03);
  touch-action: none;
}
.yore-cardtable .pile.pile-trick { border: none; background: transparent; }
.yore-cardtable .pile.pile-hand { border: none; background: transparent; }
.yore-cardtable .pile-label {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: 'VT323', monospace;
  font-size: 26px;
  color: rgb(var(--c-fg) / 0.35);
  pointer-events: none;
}
.yore-cardtable .card {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid rgb(20 30 60 / 0.55);
  border-radius: 4px;
  background: #fdfdfb;
  cursor: var(--cursor-pointer);
  font-family: 'Geist Mono', 'VT323', monospace;
  font-weight: 500;
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  transition: box-shadow 0.12s ease;
  touch-action: none;
}
.yore-cardtable .card.red    { color: #b8202a; }
.yore-cardtable .card.black  { color: #0d0f1a; }
.yore-cardtable .card.dragging { box-shadow: 0 6px 14px rgb(0 0 0 / 0.35); cursor: var(--cursor-grabbing); }
.yore-cardtable .card.selected { outline: 2px solid rgb(var(--c-accent) / 1); outline-offset: 1px; }
.yore-cardtable .card.covered { cursor: var(--cursor-default); }
.yore-cardtable .card.raised {
  outline: 2px solid rgb(var(--c-accent) / 0.9);
  outline-offset: 1px;
  transform: translateY(-8px);
  transition: transform 0.12s ease;
}
@media (prefers-color-scheme: dark) {
  .yore-cardtable .card { background: #efeee8; border-color: rgb(220 230 245 / 0.4); }
  .yore-cardtable .card.red { color: #c63a44; }
  .yore-cardtable .card.black { color: #0d0f1a; }
}
.yore-cardtable .card-corner {
  position: absolute;
  font-size: 11px;
  line-height: 1.05;
  text-align: center;
  white-space: pre-line;
  font-weight: 700;
  padding: 2px 3px 0;
}
.yore-cardtable .card-corner.tl { top: 0; left: 0; }
.yore-cardtable .card-corner.br { bottom: 0; right: 0; transform: rotate(180deg); transform-origin: center; }
.yore-cardtable .card-pip {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28px;
  pointer-events: none;
}
.yore-cardtable .card.down { background: transparent; }
.yore-cardtable .card.down .card-back {
  position: absolute;
  inset: 2px;
  background:
    repeating-linear-gradient(45deg,
      rgb(var(--c-accent) / 0.55) 0 4px,
      rgb(var(--c-accent) / 0.85) 4px 8px),
    repeating-linear-gradient(-45deg,
      rgb(var(--c-accent) / 0.0) 0 6px,
      rgb(var(--c-accent) / 0.18) 6px 12px),
    rgb(var(--c-accent) / 0.6);
  border-radius: 3px;
}
.yore-cardtable-status {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 6px;
  text-align: center;
  font-family: 'VT323', monospace;
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.9);
  pointer-events: none;
}
`;

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  isDragging: boolean;
  cards: TCard[];
  startPos: { x: number; y: number }[];
  from: TPile;
  found: CardTap;
};

type TapOnlyState = {
  startX: number;
  startY: number;
  startedAt: number;
  found: CardTap;
};

export class CardTable extends Widget {
  private tPiles = new Map<PileId, TPile>();
  private tCards = new Map<CardId, TCard>();
  private statusEl: El | null = null;

  private canDragFn: ((t: CardTap) => CardId[] | null) | null = null;
  private canDropFn: ((cards: CardId[], from: PileId, to: PileId) => boolean) | null = null;
  private moveFn: ((m: CardMove) => void) | null = null;
  private tapFn: ((t: CardTap) => void) | null = null;
  private doubleTapFn: ((t: CardTap) => void) | null = null;
  private pileTapFn: ((pile: PileId) => void) | null = null;
  private pressFn: ((t: CardTap) => void) | null = null;
  private soundsFn: ((cue: CardSoundCue) => void) | null = null;

  private drag: DragState | null = null;
  private tapOnly: TapOnlyState | null = null;
  private lastTapTime = 0;
  private lastTapCardId: CardId | null = null;

  constructor() {
    super("div");
    this.cls("yore-cardtable").rootCss(CARD_TABLE_CSS);
    // The classic `.solitaire-board`/`.hearts-board` box, inline: a fixed-size
    // content-box board (games size it via `.w()/.h()` to their MIN_W/MIN_H)
    // whose 14px padding does NOT offset the absolutely-positioned cards.
    this.set("position", "relative")
      .set("box-sizing", "content-box")
      .set("flex", "0 0 auto")
      .set("overflow", "hidden")
      .set("padding", "14px");
    this.disposers.push(
      this.node.onPointerStream({
        onDown: (p, ctl) => this.pointerDown(p, ctl),
        onMove: (p) => this.pointerMove(p),
        onUp: (p) => this.pointerUp(p),
        onCancel: () => this.pointerCancel(),
      }),
    );
  }

  // ── rules & events (fluent, replaceable per game mount) ──

  canDrag(fn: (t: CardTap) => CardId[] | null): this {
    this.canDragFn = fn;
    return this;
  }
  canDrop(fn: (cards: CardId[], from: PileId, to: PileId) => boolean): this {
    this.canDropFn = fn;
    return this;
  }
  /** A legal drop was released — the game MUST commit it (push its undo
   *  snapshot, then `moveCards(m.cards, m.to)`); the widget has not mutated
   *  anything yet when this fires. */
  onMove(fn: (m: CardMove) => void): this {
    this.moveFn = fn;
    return this;
  }
  onTap(fn: (t: CardTap) => void): this {
    this.tapFn = fn;
    return this;
  }
  onDoubleTap(fn: (t: CardTap) => void): this {
    this.doubleTapFn = fn;
    return this;
  }
  /** A press on a pile's empty frame (below its cards) — stock clicks. */
  onPileTap(fn: (pile: PileId) => void): this {
    this.pileTapFn = fn;
    return this;
  }
  /** A pointerdown on a card, fired immediately (before any drag/tap
   *  resolution) — hearts and pyramid act on press, not release. */
  onPress(fn: (t: CardTap) => void): this {
    this.pressFn = fn;
    return this;
  }
  /** The widget's own gesture cues ("place" on a committed drop, "invalid" on
   *  a rejected one) — the game passes its sfx player. */
  sounds(fn: (cue: CardSoundCue) => void): this {
    this.soundsFn = fn;
    return this;
  }

  /** Clear the whole table for a fresh game mount: piles, cards, handlers,
   *  sounds, status. Widget children (overlay panels) survive. */
  reset(): void {
    this.clearCards();
    for (const p of this.tPiles.values()) p.el.remove();
    this.tPiles.clear();
    this.canDragFn = null;
    this.canDropFn = null;
    this.moveFn = null;
    this.tapFn = null;
    this.doubleTapFn = null;
    this.pileTapFn = null;
    this.pressFn = null;
    this.soundsFn = null;
    this.setStatus("");
  }

  // ── board structure ──

  /** (Re)build the pile layout. Removes existing piles AND cards (a new deal
   *  starts clean) — but never the widget's other children. */
  setPiles(specs: PileSpec[]): void {
    this.clearCards();
    for (const p of this.tPiles.values()) p.el.remove();
    this.tPiles.clear();
    for (const spec of specs) {
      const el = createEl("div");
      el.addClass("pile");
      el.addClass("pile-" + spec.type);
      el.setData("pileId", spec.id);
      el.style("left", spec.x + "px");
      el.style("top", spec.y + "px");
      el.style("width", CARD_W + "px");
      el.style("height", CARD_H + "px");
      if (spec.label || spec.labelIcon) {
        const lbl = createEl("div");
        lbl.addClass("pile-label");
        if (spec.labelIcon) {
          const ic = createEl("span");
          ic.addClass("px-icon");
          ic.addClass(spec.labelIcon);
          lbl.append(ic);
        } else if (spec.label) {
          lbl.text(spec.label);
        }
        el.append(lbl);
      }
      this.node.append(el);
      this.tPiles.set(spec.id, {
        id: spec.id,
        type: spec.type,
        x: spec.x,
        y: spec.y,
        fan: spec.fan ?? DEFAULT_FAN[spec.type] ?? 0,
        fanX: spec.fanX ?? 0,
        maxHeight: spec.maxHeight,
        zBase: spec.zBase ?? 100,
        el,
        cards: [],
      });
    }
  }

  /** Remove every card element and empty every pile — piles/handlers stay
   *  (hearts' new hand re-deals into the same table). */
  clearCards(): void {
    for (const c of this.tCards.values()) c.el.remove();
    this.tCards.clear();
    for (const p of this.tPiles.values()) p.cards = [];
    this.drag = null;
    this.tapOnly = null;
  }

  /** Set a pile's contents authoritatively (create/adopt/re-home cards, apply
   *  each spec's faceUp). `animate: true` FLIPs every listed card from its
   *  current position to its slot (hearts' pass exchange); default teleports
   *  (relayout) — restores, deals, resyncs. Cards previously in this pile but
   *  absent from `cards` are orphaned untouched (a multi-pile exchange claims
   *  them with subsequent `place` calls). */
  place(pileId: PileId, cards: CardSpec[], opts: { animate?: boolean } = {}): Promise<void> {
    const pile = this.tPiles.get(pileId);
    if (!pile) return Promise.resolve();
    const list: TCard[] = [];
    for (const spec of cards) {
      let c = this.tCards.get(spec.id);
      if (!c) {
        c = this.makeCard(spec);
        this.tCards.set(spec.id, c);
        this.node.append(c.el);
      } else if (c.faceUp !== spec.faceUp) {
        c.faceUp = spec.faceUp;
        this.renderFace(c);
      }
      if (c.pileId && c.pileId !== pileId) {
        const old = this.tPiles.get(c.pileId);
        if (old) {
          const i = old.cards.indexOf(c);
          if (i !== -1) old.cards.splice(i, 1);
        }
      }
      list.push(c);
    }
    for (const prev of pile.cards) {
      if (!list.includes(prev)) prev.pileId = null;
    }
    pile.cards = list;
    for (const c of list) {
      c.pileId = pileId;
      c.el.setData("pile", pileId);
    }
    if (opts.animate) {
      return Promise.all(list.map((_c, i) => this.animateToSlot(pile, i))).then(() => undefined);
    }
    this.relayout(pile);
    return Promise.resolve();
  }

  // ── reads ──

  card(id: CardId): CardSpec | null {
    const c = this.tCards.get(id);
    return c ? { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp } : null;
  }
  cardsIn(pileId: PileId): CardSpec[] {
    const pile = this.tPiles.get(pileId);
    if (!pile) return [];
    return pile.cards.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp }));
  }
  topCardOf(pileId: PileId): CardSpec | null {
    const pile = this.tPiles.get(pileId);
    const c = pile && pile.cards.length ? pile.cards[pile.cards.length - 1] : null;
    return c ? { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp } : null;
  }
  /** Every card currently on the table, in creation order (pyramid's win
   *  waterfall sweeps them all, stock and waste included). */
  allCards(): CardId[] {
    return [...this.tCards.keys()];
  }
  /** The exact persisted-savegame shape: every pile's cards as plain specs. */
  snapshot(): Record<PileId, CardSpec[]> {
    const snap: Record<PileId, CardSpec[]> = {};
    for (const [pid] of this.tPiles) snap[pid] = this.cardsIn(pid);
    return snap;
  }

  // ── commands ──

  /** Move cards (in order) onto `toPile`: splice from their current piles,
   *  append, FLIP each to its new slot, relayout the vacated source piles.
   *  Resolves when the motion settles. No sound — the widget's own "place"
   *  cue belongs to the drag gesture, not to programmatic moves. */
  moveCards(cardIds: CardId[], toPile: PileId): Promise<void> {
    const to = this.tPiles.get(toPile);
    if (!to) return Promise.resolve();
    const moving = cardIds.map((id) => this.tCards.get(id)).filter((c): c is TCard => Boolean(c));
    const sources = new Set<TPile>();
    for (const c of moving) {
      if (c.pileId && c.pileId !== toPile) {
        const src = this.tPiles.get(c.pileId);
        if (src) {
          const i = src.cards.indexOf(c);
          if (i !== -1) src.cards.splice(i, 1);
          sources.add(src);
        }
      } else if (c.pileId === toPile) {
        const i = to.cards.indexOf(c);
        if (i !== -1) to.cards.splice(i, 1);
      }
    }
    const startIdx = to.cards.length;
    for (const c of moving) {
      to.cards.push(c);
      c.pileId = toPile;
    }
    const motions = moving.map((_c, i) => this.animateToSlot(to, startIdx + i));
    for (const src of sources) this.relayout(src);
    return Promise.all(motions).then(() => undefined);
  }

  /** Flip a card face-up/down. Animated: the classic two-half rotateY with the
   *  face swapped at the midpoint; `animate: false` swaps instantly. */
  flip(cardId: CardId, faceUp: boolean, opts: { animate?: boolean } = {}): Promise<void> {
    const c = this.tCards.get(cardId);
    if (!c) return Promise.resolve();
    const swap = (): void => {
      c.faceUp = faceUp;
      this.renderFace(c);
    };
    if (opts.animate === false || prefersReducedMotion()) {
      swap();
      return Promise.resolve();
    }
    const half = FLIP_MS / 2;
    return c.el
      .animate([{ transform: "rotateY(0deg)" }, { transform: "rotateY(90deg)" }], {
        duration: half,
        easing: "ease-in",
        fill: "forwards",
      })
      .then(() => {
        swap();
        return c.el.animate([{ transform: "rotateY(90deg)" }, { transform: "rotateY(0deg)" }], {
          duration: half,
          easing: "ease-out",
        });
      });
  }

  /** Stagger-animate already-placed cards from `originPile`'s spot to their
   *  slots — the deal. Cards are parked at the origin (z 999) first; each step
   *  then FLIPs one card home. Returns a cancel fn. Under reduced motion the
   *  whole deal settles immediately. */
  dealAnimate(
    originPile: PileId,
    cardIds: CardId[],
    staggerMs = DEAL_STAGGER_MS,
  ): { cancel(): void } {
    const origin = this.tPiles.get(originPile);
    if (!origin) return { cancel: () => {} };
    for (const id of cardIds) {
      const c = this.tCards.get(id);
      if (!c) continue;
      this.setCardPos(c, origin.x, origin.y);
      c.el.style("z-index", "999");
    }
    let canceled = false;
    const reduce = prefersReducedMotion();
    const step = (id: CardId): void => {
      const c = this.tCards.get(id);
      const pile = c?.pileId ? this.tPiles.get(c.pileId) : null;
      if (!c || !pile) return;
      const idx = pile.cards.indexOf(c);
      if (idx !== -1) void this.animateToSlot(pile, idx);
    };
    void (async () => {
      for (const id of cardIds) {
        if (canceled) return;
        step(id);
        if (reduce) continue;
        await new Promise((r) => setTimeout(r, staggerMs));
      }
    })();
    return {
      cancel: () => {
        canceled = true;
      },
    };
  }

  /** Toggle a per-card presentation state class. */
  setCardState(cardId: CardId, state: CardState, on: boolean): void {
    const c = this.tCards.get(cardId);
    if (c) c.el.toggleClass(state, on);
  }

  /** Remove cards from the table (spider's completed runs, pyramid's matched
   *  pairs — the latter with `fade: true` for the shrink-out). */
  removeCards(cardIds: CardId[], opts: { fade?: boolean } = {}): void {
    const vacated = new Set<TPile>();
    for (const id of cardIds) {
      const c = this.tCards.get(id);
      if (!c) continue;
      if (c.pileId) {
        const pile = this.tPiles.get(c.pileId);
        if (pile) {
          const i = pile.cards.indexOf(c);
          if (i !== -1) pile.cards.splice(i, 1);
          vacated.add(pile);
        }
      }
      this.tCards.delete(id);
      if (opts.fade && !prefersReducedMotion()) {
        const el = c.el;
        void el
          .animate(
            [
              { transform: "scale(1)", opacity: 1 },
              { transform: "scale(0.6)", opacity: 0 },
            ],
            { duration: 220, easing: "cubic-bezier(0.55, 0, 0.65, 1)", fill: "forwards" },
          )
          .then(() => el.remove());
      } else {
        c.el.remove();
      }
    }
    // A shrunk pile can change its compressed fan (Spider's maxHeight
    // columns) — resettle the survivors.
    for (const pile of vacated) this.relayout(pile);
  }

  /** The invalid-drop wiggle (also used by spider's refused stock deal? no —
   *  games trigger it explicitly where the classic engine did). */
  shake(cardId: CardId): void {
    const c = this.tCards.get(cardId);
    if (!c || prefersReducedMotion()) return;
    void c.el.animate(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-4px)" },
        { transform: "translateX(4px)" },
        { transform: "translateX(-2px)" },
        { transform: "translateX(0)" },
      ],
      { duration: 180, easing: "ease-out" },
    );
  }

  /** The classic Windows-Solitaire winning waterfall: cards launch with random
   *  horizontal velocity, fall under gravity, bounce off the board's bottom
   *  edge, roll offscreen. rAF-driven (per-frame trajectories). */
  winWaterfall(cardIds: CardId[]): Promise<void> {
    const els = cardIds.map((id) => this.tCards.get(id)).filter((c): c is TCard => Boolean(c));
    if (els.length === 0 || prefersReducedMotion()) return Promise.resolve();
    const board = this.node.measure();
    const cards = els.map((c, i) => {
      const r = c.el.measure();
      return {
        c,
        x: c.x,
        y: c.y,
        vx: (Math.random() - 0.5) * 8 - (i % 2 ? 4 : -4),
        vy: -Math.random() * 4 - 1,
        w: r.width,
        h: r.height,
        alive: true,
      };
    });
    const gravity = 0.35;
    const restitution = 0.78;
    const bottom = board.height;
    const left = -200;
    const right = board.width + 200;
    let nextIdx = 0;
    let launched = 0;
    const launchEvery = 6; // frames between launches
    let frame = 0;
    return new Promise<void>((resolve) => {
      const tick = (): void => {
        frame++;
        if (frame % launchEvery === 0 && nextIdx < cards.length) {
          launched++;
          nextIdx++;
        }
        let anyAlive = false;
        for (let i = 0; i < launched; i++) {
          const f = cards[i];
          if (!f.alive) continue;
          f.vy += gravity;
          f.x += f.vx;
          f.y += f.vy;
          if (f.y + f.h > bottom) {
            f.y = bottom - f.h;
            f.vy = -f.vy * restitution;
            // Friction so it eventually rolls offscreen
            f.vx *= 0.98;
          }
          this.setCardPos(f.c, f.x, f.y);
          if (f.x < left || f.x > right) f.alive = false;
          else anyAlive = true;
        }
        if (anyAlive || nextIdx < cards.length) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
  }

  /** The board's bottom-center status line (pyramid's win/lose text, hearts'
   *  turn prompt). Empty string hides nothing — it's just empty text. */
  setStatus(text: string): void {
    if (!this.statusEl) {
      if (!text) return;
      this.statusEl = createEl("div");
      this.statusEl.addClass("yore-cardtable-status");
      this.node.append(this.statusEl);
    }
    this.statusEl.text(text);
  }

  // ── internals ──

  private makeCard(spec: CardSpec): TCard {
    const el = createEl("div");
    el.addClass("card");
    el.addClass(isRedSuit(spec.suit) ? "red" : "black");
    el.setData("id", spec.id);
    el.setData("suit", spec.suit);
    el.setData("rank", String(spec.rank));
    el.style("width", CARD_W + "px");
    el.style("height", CARD_H + "px");
    const c: TCard = {
      id: spec.id,
      suit: spec.suit,
      rank: spec.rank,
      faceUp: spec.faceUp,
      el,
      x: 0,
      y: 0,
      pileId: null,
    };
    this.renderFace(c);
    return c;
  }

  private renderFace(c: TCard): void {
    c.el.toggleClass("down", !c.faceUp);
    c.el.clearChildren();
    if (!c.faceUp) {
      const back = createEl("div");
      back.addClass("card-back");
      c.el.append(back);
      return;
    }
    const label = rankLabel(c.rank);
    const tl = createEl("div");
    tl.addClass("card-corner");
    tl.addClass("tl");
    tl.text(label + "\n" + c.suit);
    const pip = createEl("div");
    pip.addClass("card-pip");
    pip.text(c.suit);
    const br = createEl("div");
    br.addClass("card-corner");
    br.addClass("br");
    br.text(label + "\n" + c.suit);
    c.el.append(tl);
    c.el.append(pip);
    c.el.append(br);
  }

  private setCardPos(c: TCard, x: number, y: number): void {
    c.x = x;
    c.y = y;
    c.el.style("left", x + "px");
    c.el.style("top", y + "px");
  }

  private relayout(pile: TPile): void {
    for (let i = 0; i < pile.cards.length; i++) {
      const c = pile.cards[i];
      const { x, y } = pileSlotPos(pile, i);
      this.setCardPos(c, x, y);
      c.el.style("z-index", String(pile.zBase + i));
      c.el.setData("pile", pile.id);
    }
  }

  /** FLIP a card at `index` to its slot in `pile` (position + z assigned, then
   *  a translate from the old spot back to zero). */
  private animateToSlot(pile: TPile, index: number): Promise<void> {
    const c = pile.cards[index];
    if (!c) return Promise.resolve();
    const { x, y } = pileSlotPos(pile, index);
    c.el.setData("pile", pile.id);
    c.el.style("z-index", String(pile.zBase + index));
    return this.moveTo(c, x, y, MOVE_MS);
  }

  private moveTo(c: TCard, toX: number, toY: number, ms: number): Promise<void> {
    const fromX = c.x;
    const fromY = c.y;
    this.setCardPos(c, toX, toY);
    if (prefersReducedMotion()) return Promise.resolve();
    const dx = fromX - toX;
    const dy = fromY - toY;
    if (dx === 0 && dy === 0) return Promise.resolve();
    return c.el.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
      { duration: ms, easing: MOVE_EASING },
    );
  }

  // ── the drag/tap gesture (the old dnd.ts, on the platform stream) ──

  private lookup(id: CardId): { card: TCard; pile: TPile; idx: number } | null {
    const card = this.tCards.get(id);
    if (!card || !card.pileId) return null;
    const pile = this.tPiles.get(card.pileId);
    if (!pile) return null;
    const idx = pile.cards.indexOf(card);
    if (idx === -1) return null;
    return { card, pile, idx };
  }

  private pointerDown(p: PointerSample, ctl: PointerStreamCtl): void {
    if (p.button !== 0) return;
    const cardEl = this.node.elementUnderPoint(p.clientX, p.clientY, ".card");
    if (!cardEl) {
      // Press on an empty pile region (stock click / empty-space click).
      const pileEl = this.node.elementUnderPoint(p.clientX, p.clientY, ".pile");
      const pid = pileEl?.getData("pileId");
      if (pid && this.tPiles.has(pid)) this.pileTapFn?.(pid);
      return;
    }
    const id = cardEl.getData("id");
    if (!id) return;
    const found = this.lookup(id);
    if (!found) return;
    const tap: CardTap = { card: id, pile: found.pile.id, index: found.idx };
    this.pressFn?.(tap);
    const picks = this.canDragFn?.(tap) ?? null;
    if (!picks || picks.length === 0) {
      // Not draggable but tappable (pyramid matches, auto-place taps).
      this.tapOnly = {
        startX: p.clientX,
        startY: p.clientY,
        startedAt: performance.now(),
        found: tap,
      };
      return;
    }
    const cards = picks.map((cid) => this.tCards.get(cid)).filter((c): c is TCard => Boolean(c));
    this.drag = {
      pointerId: p.pointerId,
      startX: p.clientX,
      startY: p.clientY,
      isDragging: false,
      cards,
      startPos: cards.map((c) => ({ x: c.x, y: c.y })),
      from: found.pile,
      found: tap,
    };
    ctl.capture();
    p.preventDefault();
  }

  private pointerMove(p: PointerSample): void {
    if (this.tapOnly) {
      if (
        Math.hypot(p.clientX - this.tapOnly.startX, p.clientY - this.tapOnly.startY) >
        DRAG_THRESHOLD
      ) {
        this.tapOnly = null;
      }
    }
    const d = this.drag;
    if (!d || p.pointerId !== d.pointerId) return;
    const dx = p.clientX - d.startX;
    const dy = p.clientY - d.startY;
    if (!d.isDragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      d.isDragging = true;
      // Lift cards to a high z-index so they paint over everything.
      for (const c of d.cards) {
        c.el.addClass("dragging");
        c.el.style("z-index", "9999");
      }
    }
    for (let i = 0; i < d.cards.length; i++) {
      const r = d.startPos[i];
      this.setCardPos(d.cards[i], r.x + dx, r.y + dy);
    }
  }

  private pointerUp(p: PointerSample): void {
    if (this.tapOnly) {
      const t = this.tapOnly;
      this.tapOnly = null;
      const moved = Math.hypot(p.clientX - t.startX, p.clientY - t.startY) > DRAG_THRESHOLD;
      if (!moved && performance.now() - t.startedAt <= 600) this.handleTap(t.found);
      return;
    }
    const d = this.drag;
    if (!d || p.pointerId !== d.pointerId) return;
    this.drag = null;
    for (const c of d.cards) c.el.removeClass("dragging");
    if (!d.isDragging) {
      this.handleTap(d.found);
      return;
    }
    const board = this.node.measure();
    const target = pickHitPile(this.tPiles.values(), p.clientX - board.left, p.clientY - board.top);
    const ok =
      target &&
      target !== d.from &&
      (this.canDropFn?.(
        d.cards.map((c) => c.id),
        d.from.id,
        target.id,
      ) ??
        false);
    if (ok && target) {
      this.moveFn?.({ cards: d.cards.map((c) => c.id), from: d.from.id, to: target.id });
      this.soundsFn?.("place");
    } else {
      // Snap back: restore original positions (z stays lifted until the next
      // relayout — classic behavior).
      for (let i = 0; i < d.cards.length; i++) {
        const r = d.startPos[i];
        this.setCardPos(d.cards[i], r.x, r.y);
      }
      if (target && target !== d.from) {
        // Tried to drop but it wasn't legal.
        this.soundsFn?.("invalid");
        if (d.cards[0]) this.shake(d.cards[0].id);
      }
    }
  }

  private pointerCancel(): void {
    this.tapOnly = null;
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    for (let i = 0; i < d.cards.length; i++) {
      const c = d.cards[i];
      c.el.removeClass("dragging");
      const r = d.startPos[i];
      this.setCardPos(c, r.x, r.y);
    }
  }

  private handleTap(found: CardTap): void {
    const now = performance.now();
    const isDouble = now - this.lastTapTime < DOUBLE_TAP_MS && this.lastTapCardId === found.card;
    this.lastTapTime = now;
    this.lastTapCardId = found.card;
    if (isDouble && this.doubleTapFn) this.doubleTapFn(found);
    else this.tapFn?.(found);
  }
}
