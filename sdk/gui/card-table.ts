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

import { pointerSampleFrom, type PointerSample, type PointerStreamCtl } from "../platform/dom.ts";
import { accent, animate, Box, fg, Icon, prefersReducedMotion, Widget } from "./toolkit.ts";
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

function listenToCardPointerStream(
  element: HTMLElement,
  opts: {
    onDown(p: PointerSample, ctl: PointerStreamCtl): void;
    onMove(p: PointerSample): void;
    onUp(p: PointerSample): void;
    onCancel(): void;
  },
): () => void {
  const down = (event: PointerEvent) =>
    opts.onDown(pointerSampleFrom(event), {
      capture: () => element.setPointerCapture(event.pointerId),
    });
  const move = (event: PointerEvent) => opts.onMove(pointerSampleFrom(event));
  const up = (event: PointerEvent) => {
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    opts.onUp(pointerSampleFrom(event));
  };
  const cancel = () => opts.onCancel();
  element.addEventListener("pointerdown", down);
  element.addEventListener("pointermove", move);
  element.addEventListener("pointerup", up);
  element.addEventListener("pointercancel", cancel);
  return () => {
    element.removeEventListener("pointerdown", down);
    element.removeEventListener("pointermove", move);
    element.removeEventListener("pointerup", up);
    element.removeEventListener("pointercancel", cancel);
  };
}

function elementUnderPoint(
  container: HTMLElement,
  x: number,
  y: number,
  selector: string,
): HTMLElement | null {
  const root = container.getRootNode();
  if (!(root instanceof Document) && !(root instanceof ShadowRoot)) return null;
  const hit = root.elementFromPoint(x, y);
  if (!(hit instanceof Element)) return null;
  const match = hit.closest(selector);
  return match instanceof HTMLElement && container.contains(match) ? match : null;
}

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
  view: CardView;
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
  view: PileView;
  cards: TCard[];
}

const DRAG_THRESHOLD = 4; // px before we treat a press as a drag
const DOUBLE_TAP_MS = 280;
const cardIdByElement = new WeakMap<object, CardId>();
const pileIdByElement = new WeakMap<object, PileId>();

class PileView extends Widget {
  constructor(spec: PileSpec) {
    super("yore-card-pile");
    pileIdByElement.set(this.node, spec.id);
    this.absolute()
      .boxBorder()
      .left(spec.x)
      .top(spec.y)
      .w(CARD_W)
      .h(CARD_H)
      .border(accent(0.35))
      .rounded(4)
      .bg(accent(0.03))
      .touchAction("none");
    if (spec.type === "trick" || spec.type === "hand") this.noBorder().bg("transparent");
    if (spec.label || spec.labelIcon) {
      const label = new Box()
        .absolute()
        .inset(0)
        .flexRow()
        .justify("center")
        .font("'VT323', monospace")
        .size(26)
        .color(fg(0.35))
        .noPointer();
      if (spec.labelIcon) label.child(new Icon(spec.labelIcon.replace(/^px-/, "")));
      else label.text(spec.label ?? "");
      this.child(label);
    }
  }
}

class CardView extends Widget {
  private faceChildren: Widget[] = [];
  private states = new Set<CardState>();

  constructor(spec: CardSpec) {
    super("yore-playing-card");
    cardIdByElement.set(this.node, spec.id);
    this.absolute()
      .boxBorder()
      .w(CARD_W)
      .h(CARD_H)
      .border("light-dark(rgb(20 30 60 / 0.55), rgb(220 230 245 / 0.4))")
      .rounded(4)
      .bg("light-dark(#fdfdfb, #efeee8)")
      .cursor("pointer")
      .font("'Geist Mono', 'VT323', monospace")
      .weight(500)
      .color(isRedSuit(spec.suit) ? "light-dark(#b8202a, #c63a44)" : "#0d0f1a")
      .shadow("0 1px 2px rgb(0 0 0 / 0.18)")
      .transition("box-shadow, transform", 120)
      .touchAction("none");
    this.renderFace(spec.faceUp, spec.rank, spec.suit);
  }

  renderFace(faceUp: boolean, rank: number, suit: Suit): void {
    for (const child of this.faceChildren) child.dispose();
    this.faceChildren = [];
    this.clearChildren();
    this.bg(faceUp ? "light-dark(#fdfdfb, #efeee8)" : "transparent");
    if (!faceUp) {
      this.addFaceChild(
        new Box()
          .absolute()
          .inset(2)
          .bg(
            `repeating-linear-gradient(45deg, ${accent(0.55)} 0 4px, ${accent(0.85)} 4px 8px), ` +
              `repeating-linear-gradient(-45deg, transparent 0 6px, ${accent(0.18)} 6px 12px), ` +
              accent(0.6),
          )
          .rounded(3),
      );
      return;
    }
    const text = `${rankLabel(rank)}\n${suit}`;
    this.addFaceChild(
      new Box()
        .absolute()
        .top(0)
        .left(0)
        .size(11)
        .lineHeight(1.05)
        .align("center")
        .preLine()
        .weight(700)
        .padT(2)
        .padX(3)
        .text(text),
    );
    this.addFaceChild(
      new Box().absolute().inset(0).flexRow().justify("center").size(28).noPointer().text(suit),
    );
    this.addFaceChild(
      new Box()
        .absolute()
        .bottom(0)
        .right(0)
        .size(11)
        .lineHeight(1.05)
        .align("center")
        .preLine()
        .weight(700)
        .padT(2)
        .padX(3)
        .rotate(180)
        .text(text),
    );
  }

  setState(state: CardState, on: boolean): void {
    if (on) this.states.add(state);
    else this.states.delete(state);
    const dragging = this.states.has("dragging");
    const raised = this.states.has("raised");
    const selected = this.states.has("selected");
    this.shadow(dragging ? "0 6px 14px rgb(0 0 0 / 0.35)" : "0 1px 2px rgb(0 0 0 / 0.18)")
      .cursor(dragging ? "grabbing" : this.states.has("covered") ? "default" : "pointer")
      .outline(selected || raised ? `2px solid ${accent(selected ? 1 : 0.9)}` : "none")
      .outlineOffset(selected || raised ? 1 : 0)
      .translate(0, raised ? -8 : 0);
  }

  private addFaceChild(child: Widget): void {
    this.appendWidget(child);
    this.faceChildren.push(child);
  }
}

class CardStatus extends Box {
  constructor() {
    super();
    this.absolute()
      .left(0)
      .right(0)
      .bottom(6)
      .align("center")
      .font("'VT323', monospace")
      .size(18)
      .color(fg(0.9))
      .noPointer();
  }
}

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
  private statusView: CardStatus | null = null;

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
    // The classic `.solitaire-board`/`.hearts-board` box, inline: a fixed-size
    // content-box board (games size it via `.w()/.h()` to their MIN_W/MIN_H)
    // whose 14px padding does NOT offset the absolutely-positioned cards.
    this.relative().boxContent().flexNone().clip().p(14);
    this.disposers.push(
      listenToCardPointerStream(this.node, {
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
    for (const p of this.tPiles.values()) p.view.dispose();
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
    for (const p of this.tPiles.values()) p.view.dispose();
    this.tPiles.clear();
    for (const spec of specs) {
      const view = new PileView(spec);
      this.appendWidget(view);
      this.tPiles.set(spec.id, {
        id: spec.id,
        type: spec.type,
        x: spec.x,
        y: spec.y,
        fan: spec.fan ?? DEFAULT_FAN[spec.type] ?? 0,
        fanX: spec.fanX ?? 0,
        maxHeight: spec.maxHeight,
        zBase: spec.zBase ?? 100,
        view,
        cards: [],
      });
    }
  }

  /** Remove every card element and empty every pile — piles/handlers stay
   *  (hearts' new hand re-deals into the same table). */
  clearCards(): void {
    for (const c of this.tCards.values()) c.view.dispose();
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
        this.appendWidget(c.view);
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
    return animate(c.view, [{ transform: "rotateY(0deg)" }, { transform: "rotateY(90deg)" }], {
      duration: half,
      easing: "ease-in",
      fill: "forwards",
    }).then(() => {
      swap();
      return animate(c.view, [{ transform: "rotateY(90deg)" }, { transform: "rotateY(0deg)" }], {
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
      c.view.z(999);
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
    c?.view.setState(state, on);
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
        void animate(
          c.view,
          [
            { transform: "scale(1)", opacity: 1 },
            { transform: "scale(0.6)", opacity: 0 },
          ],
          { duration: 220, easing: "cubic-bezier(0.55, 0, 0.65, 1)", fill: "forwards" },
        ).then(() => c.view.dispose());
      } else {
        c.view.dispose();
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
    void animate(
      c.view,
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
    const board = this.node.getBoundingClientRect();
    const cards = els.map((c, i) => {
      const r = c.view.rect();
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
    if (!this.statusView) {
      if (!text) return;
      this.statusView = new CardStatus();
      this.appendWidget(this.statusView);
    }
    this.statusView.text(text);
  }

  // ── internals ──

  private makeCard(spec: CardSpec): TCard {
    const view = new CardView(spec);
    const c: TCard = {
      id: spec.id,
      suit: spec.suit,
      rank: spec.rank,
      faceUp: spec.faceUp,
      view,
      x: 0,
      y: 0,
      pileId: null,
    };
    this.renderFace(c);
    return c;
  }

  private renderFace(c: TCard): void {
    c.view.renderFace(c.faceUp, c.rank, c.suit);
  }

  private setCardPos(c: TCard, x: number, y: number): void {
    c.x = x;
    c.y = y;
    c.view.left(x).top(y);
  }

  private relayout(pile: TPile): void {
    for (let i = 0; i < pile.cards.length; i++) {
      const c = pile.cards[i];
      const { x, y } = pileSlotPos(pile, i);
      this.setCardPos(c, x, y);
      c.view.z(pile.zBase + i);
    }
  }

  /** FLIP a card at `index` to its slot in `pile` (position + z assigned, then
   *  a translate from the old spot back to zero). */
  private animateToSlot(pile: TPile, index: number): Promise<void> {
    const c = pile.cards[index];
    if (!c) return Promise.resolve();
    const { x, y } = pileSlotPos(pile, index);
    c.view.z(pile.zBase + index);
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
    return animate(
      c.view,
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
    const cardEl = elementUnderPoint(this.node, p.clientX, p.clientY, "yore-playing-card");
    if (!cardEl) {
      // Press on an empty pile region (stock click / empty-space click).
      const pileEl = elementUnderPoint(this.node, p.clientX, p.clientY, "yore-card-pile");
      const pid = pileEl ? pileIdByElement.get(pileEl) : undefined;
      if (pid && this.tPiles.has(pid)) this.pileTapFn?.(pid);
      return;
    }
    const id = cardIdByElement.get(cardEl);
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
        c.view.setState("dragging", true);
        c.view.z(9999);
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
    for (const c of d.cards) c.view.setState("dragging", false);
    if (!d.isDragging) {
      this.handleTap(d.found);
      return;
    }
    const board = this.node.getBoundingClientRect();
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
      c.view.setState("dragging", false);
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
