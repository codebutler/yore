// CardTable — the toolkit widget for card games (#627 Phase 4, issue #864).
// One widget owns the whole retained card scene: pile containers, card faces,
// the pointer-capture drag between piles, and the FLIP/deal/flip/waterfall
// animations — everything sdk/lib/cards's DOM half (card-el/pile/dnd/anim)
// used to do, absorbed here so the card apps (solitaire's four variants,
// hearts) are DOM-free rule modules over typed value events.
//
// CardTable itself is the retained scene. Hearts and Solitaire compose it
// directly into their retained windows; hit routing, capture, measurement,
// paint, and motion never leave the closed retained protocol.
//
// Contract (epic #627 decision 5 — no DOM event type crosses upward):
//   - Rules go IN as pure predicates over ids: `canDrag(tap) → CardId[]|null`,
//     `canDrop(cards, from, to) → boolean`.
//   - Gestures come OUT as value events: `onMove({cards, from, to})` for a
//     committed drop, `onTap`/`onDoubleTap` (release-based, solitaire),
//     `onCardPress` (pointerdown-based, hearts/pyramid), `onPileTap` (a press on
//     an empty pile's frame — stock clicks).
//   - The widget holds the authoritative pile-contents model; games read it
//     through `cardsIn`/`topCardOf`/`card`/`pileSnapshot` (the latter returns the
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

/**
 * Card games' table: `CardTable`, the retained scene of piles and cards with
 * drag, deal, flip and win animations, and its `CardTableBar` of commands.
 * The game's rules stay the game's: a press asks which cards lift, a drop
 * proposes a move, and the game commits or refuses it.
 *
 * @wren-service Cards
 */

import { Style } from "./internal/style.ts";
import { EmptyNote } from "./internal/widgets/empty-note.ts";
import { effect, signal, type ReadSignal } from "../std/signal.ts";
import {
  Box,
  Button,
  Icon,
  accentColor,
  buttonColor,
  foregroundColor,
  rgbColor,
  transparentColor,
} from "./toolkit.ts";
import type { PointerSample } from "./internal/widgets/widget.ts";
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
} from "./internal/card-table-geom.ts";

export type {
  CardId,
  CardMove,
  CardSpec,
  CardTap,
  PileId,
  PileSpec,
  PileType,
  Suit,
} from "./internal/card-table-geom.ts";
export { BOARD_PAD, CARD_H, CARD_W, pyramidSlotPos } from "./internal/card-table-geom.ts";
export type { CardSlotPos, PyramidLayout } from "./internal/card-table-geom.ts";

// ── timing (the old anim.ts constants, verbatim) ────────────────────────
/** The pause between two cards of a deal, in milliseconds. */
export const DEAL_STAGGER_MS = 35;
/** How long a card's flip takes, in milliseconds. */
export const FLIP_MS = 180;
/** How long a card's move takes, in milliseconds. */
export const MOVE_MS = 200;

/** Per-card presentation states the games toggle by id. Class names match the
 *  pre-widget sheets: `selected` (pyramid's pending pair), `covered`
 *  (pyramid's unreachable cards), `raised` (hearts' pass-selection lift — the
 *  old `.hearts-selected`), `dragging` (widget-internal, but exposed for
 *  completeness). */
export type CardState = "selected" | "covered" | "raised" | "dragging";

export type CardSoundCue = "place" | "invalid";

/** How `place` and `flip` show a change. */
export interface CardMotionOptions {
  /** Animate it (a slide, a flip); default: at once. */
  readonly animate?: boolean;
}

/** How `removeCards` takes cards away. */
export interface CardRemoveOptions {
  /** Fade them out; default: at once. */
  readonly fade?: boolean;
}

let makeBar: () => CardTableBar;
let makeButton: (label?: string) => CardTableButton;

/**
 * Makes the strip that goes across the top of a card game, over its table
 * (place it above the table in the window).
 *
 * @example
 * ```wren
 * import "gui/card-table" for Cards
 * var bar = Cards.cardTableBar()
 * bar.button("Undo")
 * ```
 */
export function cardTableBar(): CardTableBar {
  return makeBar();
}

/**
 * The strip across the top of a card game, over its table: the game's
 * title or game buttons, a Spacer, then its commands. `cardTableBar()`
 * makes one; `button(label)` adds a command to it.
 *
 * @example
 * ```wren
 * import "gui/card-table" for Cards
 * var bar = Cards.cardTableBar()
 * bar.button("New")
 * ```
 */
export class CardTableBar extends Box {
  static {
    makeBar = () => new CardTableBar();
  }

  private constructor() {
    super();
    this.flexNone()
      .flexRow()
      .items("center")
      .gap(4)
      .padX(8)
      .padY(6)
      .borderBottom(accentColor(0.3))
      .paintBackground(accentColor(0.06));
  }

  /** Adds a command button reading `label` (or nothing yet: give it an
   *  icon or bind its text) at the end of the bar, and returns it. */
  button(label?: string): CardTableButton {
    const button = makeButton(label);
    this.child(button);
    return button;
  }
}

/**
 * A command on a card game's bar (New, Undo, Mute): a compact button with
 * an accent border, larger text than a dialog's, the standard hover and
 * press washes. `CardTableBar.button` makes one.
 */
export class CardTableButton extends Button {
  static {
    makeButton = (label) => new CardTableButton(label);
  }

  private constructor(label?: string) {
    super();
    this.minW(0)
      .size(16)
      .padX(10)
      .padY(4)
      .lineHeight(1)
      .border(accentColor(0.4))
      .paintBackground(buttonColor())
      .paintForeground(foregroundColor(0.9))
      .hover(new Style().background(accentColor(0.12)))
      .active(new Style().background(accentColor(0.22)));
    if (label !== undefined) this.text(label);
  }
}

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
class PileView extends Box {
  constructor(spec: PileSpec, onDown: (pileId: PileId, sample: PointerSample) => void) {
    super(spec.type === "trick" || spec.type === "hand" ? "card-pile-clear" : "card-pile");
    this.absolute()
      .left(spec.x)
      .top(spec.y)
      .w(CARD_W)
      .h(CARD_H)
      .touchAction("none")
      .onPointer((sample) => {
        if (sample.phase === "down") onDown(spec.id, sample);
      });
    if (spec.label || spec.labelIcon) {
      const label = new Box()
        .absolute()
        .top(0)
        .right(0)
        .bottom(0)
        .left(0)
        .flexRow()
        .justify("center")
        .uiFont()
        .size(26)
        .foreground(foregroundColor(0.35))
        .noPointer();
      if (spec.labelIcon) label.child(new Icon(spec.labelIcon.replace(/^px-/, "")));
      else label.text(spec.label ?? "");
      this.child(label);
    }
  }
}

class CardView extends Box {
  private faceChildren: Box[] = [];
  private states = new Set<CardState>();

  constructor(spec: CardSpec, onDown: (cardId: CardId, sample: PointerSample) => boolean) {
    super();
    this.paint({ recipe: "playing-card" })
      .absolute()
      .w(CARD_W)
      .h(CARD_H)
      .cursor("pointer")
      .codeFont()
      .weight(500)
      .paintForeground(isRedSuit(spec.suit) ? rgbColor(184, 32, 42) : rgbColor(13, 15, 26))
      .shadow(rgbColor(0, 0, 0, 0.18), 0, 1, 2)
      .motion(["shadow", "transform"], 120)
      .touchAction("none")
      .semantics({ role: "gridcell", label: `${rankLabel(spec.rank)}${spec.suit}` })
      .onPointer((sample) => {
        if (sample.phase === "down" && onDown(spec.id, sample)) {
          return { type: "prevent-default" };
        }
      });
    this.renderFace(spec.faceUp, spec.rank, spec.suit);
  }

  renderFace(faceUp: boolean, rank: number, suit: Suit): void {
    for (const child of this.faceChildren) child.dispose();
    this.faceChildren = [];
    this.paintBackground(faceUp ? rgbColor(253, 253, 251) : transparentColor());
    if (!faceUp) {
      this.addFaceChild(new Box("playing-card-back"));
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
      new Box()
        .absolute()
        .top(0)
        .right(0)
        .bottom(0)
        .left(0)
        .flexRow()
        .justify("center")
        .size(28)
        .noPointer()
        .text(suit),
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
    this.shadow(rgbColor(0, 0, 0, dragging ? 0.35 : 0.18), 0, dragging ? 6 : 1, dragging ? 14 : 2)
      .cursor(dragging ? "grabbing" : this.states.has("covered") ? "default" : "pointer")
      .outline(
        selected || raised ? accentColor(selected ? 1 : 0.9) : transparentColor(),
        selected || raised ? 2 : 0,
        selected || raised ? 1 : 0,
      )
      .translate(0, raised ? -8 : 0);
  }

  private addFaceChild(child: Box): void {
    this.child(child);
    this.faceChildren.push(child);
  }
}

class CardStatus extends Box {
  constructor() {
    super();
    this.paint({ recipe: "card-status" })
      .absolute()
      .left(0)
      .right(0)
      .bottom(6)
      .align("center")
      .size(18)
      .paintForeground(foregroundColor(0.9))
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

/** A press on a card whose drag the game has been asked about
 *  (`onDragRequest`) and not yet answered (`dragCards`). */
type PressState = {
  pointerId: number;
  startX: number;
  startY: number;
  startedAt: number;
  /** Where the pointer is now: a late answer lifts the cards there. */
  x: number;
  y: number;
  moved: boolean;
  found: CardTap;
  from: TPile;
};

/** Cards dropped on another pile, waiting for the game to commit the move
 *  (`moveCards`) or refuse it (`rejectMove`). */
type DropState = {
  cards: TCard[];
  startPos: { x: number; y: number }[];
};

/**
 * A card game's table: piles, cards on them, and the gestures and motion of
 * a card game — drag between piles, deal, flip, shake, the win waterfall.
 * The table holds where every card is; the game decides what may move:
 * a press asks `onDragRequest` which cards lift (`dragCards`), a drop
 * proposes `onMove`, and the game commits it with `moveCards` or refuses it
 * with `rejectMove`.
 *
 * @example
 * ```wren
 * import "gui/card-table" for CardTable
 * var table = CardTable.new().felt()
 * table.setPiles([
 *   {"id": "stock", "type": "stock", "x": 0, "y": 0},
 *   {"id": "waste", "type": "waste", "x": 90, "y": 0}
 * ])
 * table.place("stock", [{"id": "AS", "suit": "♠", "rank": 1, "faceUp": false}])
 * table.onDragRequest {|tap| table.dragCards([tap.card]) }
 * table.onMove {|move|
 *   if (move.to == "waste") {
 *     table.moveCards(move.cards, move.to)
 *   } else {
 *     table.rejectMove()
 *   }
 * }
 * System.print(table.cardsIn("stock").count) //> 1
 * ```
 *
 * @wren-control icon=spade size=420x300 min=200x150 event=Move
 * @wren-category Pictures
 */
export class CardTable extends Box {
  private tPiles = new Map<PileId, TPile>();
  private tCards = new Map<CardId, TCard>();
  private statusView: CardStatus | null = null;

  private dragRequestFn: ((t: CardTap) => void) | null = null;
  private moveFn: ((m: CardMove) => void) | null = null;
  private tapFn: ((t: CardTap) => void) | null = null;
  private doubleTapFn: ((t: CardTap) => void) | null = null;
  private pileTapFn: ((pile: PileId) => void) | null = null;
  private pressFn: ((t: CardTap) => void) | null = null;
  private soundsFn: ((cue: CardSoundCue) => void) | null = null;

  private drag: DragState | null = null;
  private tapOnly: TapOnlyState | null = null;
  private press: PressState | null = null;
  private dropped: DropState | null = null;
  private dealCancel: (() => void) | null = null;
  private lastTapTime = 0;
  private lastTapCardId: CardId | null = null;
  private animationJobs = new Set<() => void>();
  private readonly pileCount = signal(0);
  /** "No piles" while it has none. */
  private readonly emptyNote = new EmptyNote(
    () => this.pileCount.get() === 0,
    (note) => this.child(note),
  );

  private reducedMotion(): boolean {
    return this.environment?.services.preferences.read().reducedMotion ?? true;
  }

  /** Cancellation settles awaiting animations so disposal cannot strand callers. */
  private wait(ms: number): Promise<boolean> {
    const environment = this.environment;
    if (!environment || this.lifecycle !== "mounted") return Promise.resolve(false);
    return new Promise((resolve) => {
      const cancel = environment.services.scheduler.delay(ms, () => {
        this.animationJobs.delete(stop);
        resolve(this.environment === environment && this.lifecycle === "mounted");
      });
      const stop = () => {
        cancel();
        this.animationJobs.delete(stop);
        resolve(false);
      };
      this.animationJobs.add(stop);
    });
  }

  /** An empty table: give it `setPiles`, then `place` its cards. */
  constructor() {
    super();
    this.own(() => {
      for (const stop of this.animationJobs) stop();
    });
    // The classic `.solitaire-board`/`.hearts-board` box, inline: a fixed-size
    // content-box board (games size it via `.w()/.h()` to their MIN_W/MIN_H)
    // whose 14px padding does NOT offset the absolutely-positioned cards.
    this.paint({ recipe: "card-table-scene" }).relative().flexNone().clip().p(14);
    this.semantics({ role: "grid", label: "Card table" }).onPointer((sample) => {
      if (sample.phase === "move") this.pointerMove(sample);
      else if (sample.phase === "up") this.pointerUp(sample);
      else if (sample.phase === "cancel") this.pointerCancel();
    });
  }

  /**
   * The note shown while it has no piles ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No piles"
   */
  empty(text: string): this {
    this.emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no piles. */
  getEmpty(): string {
    return this.emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no piles (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Paints the table as green felt. */
  felt(): this {
    return this.paint({ recipe: "card-table-felt" });
  }

  // ── rules & events (fluent, replaceable per game mount) ──

  /** A card was pressed: which cards does it lift? Answer with
   *  `dragCards(ids)` (the card and those above it that move with it), or
   *  not at all — then the press is only a tap. Without a handler no card
   *  drags. */
  onDragRequest(fn: (t: CardTap) => void): this {
    this.dragRequestFn = fn;
    return this;
  }

  /** The answer to `onDragRequest`: these cards lift with the pointer. */
  dragCards(ids: readonly CardId[]): this {
    const press = this.press;
    if (!press || ids.length === 0) return this;
    this.press = null;
    const cards = ids.map((cid) => this.tCards.get(cid)).filter((c): c is TCard => Boolean(c));
    if (!cards.length) return this;
    this.drag = {
      pointerId: press.pointerId,
      startX: press.startX,
      startY: press.startY,
      isDragging: false,
      cards,
      startPos: cards.map((c) => ({ x: c.x, y: c.y })),
      from: press.from,
      found: press.found,
    };
    // An answer that arrives after the pointer moved lifts the cards there.
    if (press.moved) this.dragTo(press.x, press.y);
    return this;
  }

  /**
   * Cards were dropped on another pile: a proposal. The game commits it —
   * its undo snapshot first, then `moveCards(move.cards, move.to)` — or
   * refuses it with `rejectMove()`, and the cards go back. Nothing has
   * moved in the model when this fires.
   *
   * @wren-design
   */
  onMove(fn: (m: CardMove) => void): this {
    this.moveFn = fn;
    return this;
  }

  /** Refuses the move `onMove` proposed: the cards snap back with a shake
   *  and the "invalid" cue. */
  rejectMove(): this {
    const drop = this.dropped;
    if (!drop) return this;
    this.dropped = null;
    for (let i = 0; i < drop.cards.length; i++) {
      const r = drop.startPos[i];
      this.setCardPos(drop.cards[i], r.x, r.y);
    }
    this.soundsFn?.("invalid");
    if (drop.cards[0]) this.shake(drop.cards[0].id);
    return this;
  }

  /** A card was tapped (pressed and released without a drag). */
  onTap(fn: (t: CardTap) => void): this {
    this.tapFn = fn;
    return this;
  }
  /** A card was tapped twice in quick succession. */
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
  onCardPress(fn: (t: CardTap) => void): this {
    this.pressFn = fn;
    return this;
  }
  /** The widget's own gesture cues ("place" on a committed drop, "invalid" on
   *  a rejected one) — the game plays its sound for each. */
  onSound(fn: (cue: CardSoundCue) => void): this {
    this.soundsFn = fn;
    return this;
  }

  /** Clear the whole table for a fresh game mount: piles, cards, handlers,
   *  sounds, status. Widget children (overlay panels) survive. */
  reset(): void {
    this.clearCards();
    for (const p of this.tPiles.values()) p.view.dispose();
    this.tPiles.clear();
    this.pileCount.set(0);
    this.dragRequestFn = null;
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
    this.pileCount.set(0);
    for (const spec of specs) {
      const view = new PileView(spec, (pileId, sample) => {
        if (sample.button === 0) this.pileTapFn?.(pileId);
      });
      this.child(view);
      this.pileCount.set(this.pileCount.get() + 1);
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
  place(pileId: PileId, cards: CardSpec[], opts: CardMotionOptions = {}): Promise<void> {
    const pile = this.tPiles.get(pileId);
    if (!pile) return Promise.resolve();
    const list: TCard[] = [];
    for (const spec of cards) {
      let c = this.tCards.get(spec.id);
      if (!c) {
        c = this.makeCard(spec);
        this.tCards.set(spec.id, c);
        this.child(c.view);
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

  /** The card `id` as it is now, or null. */
  card(id: CardId): CardSpec | null {
    const c = this.tCards.get(id);
    return c ? { id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp } : null;
  }
  /** The cards on a pile, bottom first. */
  cardsIn(pileId: PileId): CardSpec[] {
    const pile = this.tPiles.get(pileId);
    if (!pile) return [];
    return pile.cards.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank, faceUp: c.faceUp }));
  }
  /** The card on top of a pile, or null when it is empty. */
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
  pileSnapshot(): Record<PileId, CardSpec[]> {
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
    // Committing the proposed drop: the "place" cue.
    const drop = this.dropped;
    if (drop && drop.cards.some((c) => cardIds.includes(c.id))) {
      this.dropped = null;
      this.soundsFn?.("place");
    }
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
  flip(cardId: CardId, faceUp: boolean, opts: CardMotionOptions = {}): Promise<void> {
    const c = this.tCards.get(cardId);
    if (!c) return Promise.resolve();
    const swap = (): void => {
      c.faceUp = faceUp;
      this.renderFace(c);
    };
    if (opts.animate === false || this.reducedMotion()) {
      swap();
      return Promise.resolve();
    }
    const half = FLIP_MS / 2;
    return (async () => {
      c.view.motion(["transform"], half, "ease-in").rotateY(90);
      if (!(await this.wait(half))) return;
      if (!this.isLive(c)) return;
      swap();
      c.view.motion(["transform"], half, "ease-out").rotateY(0);
      if (!(await this.wait(half))) return;
    })();
  }

  /** Stagger-animate already-placed cards from `originPile`'s spot to their
   *  slots — the deal. Cards are parked at the origin (z 999) first; each step
   *  then FLIPs one card home. Returns a cancel fn. Under reduced motion the
   *  whole deal settles immediately. */
  dealAnimate(originPile: PileId, cardIds: CardId[], staggerMs = DEAL_STAGGER_MS): Promise<void> {
    this.cancelDeal();
    const origin = this.tPiles.get(originPile);
    if (!origin) return Promise.resolve();
    for (const id of cardIds) {
      const c = this.tCards.get(id);
      if (!c) continue;
      this.setCardPos(c, origin.x, origin.y);
      c.view.z(999);
    }
    let canceled = false;
    const reduce = this.reducedMotion();
    const step = (id: CardId): void => {
      const c = this.tCards.get(id);
      const pile = c?.pileId ? this.tPiles.get(c.pileId) : null;
      if (!c || !pile) return;
      const idx = pile.cards.indexOf(c);
      if (idx !== -1) void this.animateToSlot(pile, idx);
    };
    const cancel = () => {
      canceled = true;
    };
    this.dealCancel = cancel;
    return (async () => {
      for (const id of cardIds) {
        if (canceled) return;
        step(id);
        if (reduce) continue;
        if (!(await this.wait(staggerMs))) return;
      }
      if (this.dealCancel === cancel) this.dealCancel = null;
    })();
  }

  /** Stops a deal `dealAnimate` started; the cards not dealt yet stay at
   *  the origin until the next layout. */
  cancelDeal(): this {
    this.dealCancel?.();
    this.dealCancel = null;
    return this;
  }

  /** Toggle a per-card presentation state class. */
  setCardState(cardId: CardId, state: CardState, on: boolean): void {
    const c = this.tCards.get(cardId);
    c?.view.setState(state, on);
  }

  /** Remove cards from the table (spider's completed runs, pyramid's matched
   *  pairs — the latter with `fade: true` for the shrink-out). */
  removeCards(cardIds: CardId[], opts: CardRemoveOptions = {}): void {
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
      if (opts.fade && !this.reducedMotion()) {
        c.view.motion(["transform", "opacity"], 220, "ease-in").scale(0.6).opacity(0);
        void this.wait(220).then(() => c.view.dispose());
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
    if (!c || this.reducedMotion()) return;
    void (async () => {
      c.view.motion(["transform"], 45, "ease-out");
      for (const x of [-4, 4, -2, 0]) {
        if (!this.isLive(c)) return;
        c.view.translate(x, 0);
        if (!(await this.wait(45))) return;
      }
    })();
  }

  /** The classic Windows-Solitaire winning waterfall: cards launch with random
   *  horizontal velocity, fall under gravity, bounce off the board's bottom
   *  edge, roll offscreen. rAF-driven (per-frame trajectories). */
  winWaterfall(cardIds: CardId[]): Promise<void> {
    const els = cardIds.map((id) => this.tCards.get(id)).filter((c): c is TCard => Boolean(c));
    if (els.length === 0 || this.reducedMotion()) return Promise.resolve();
    const board = this.measure();
    const cards = els.map((c, i) => {
      const r = c.view.measure();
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
          if (!this.isLive(f.c)) {
            f.alive = false;
            continue;
          }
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
        if (anyAlive || nextIdx < cards.length)
          void this.wait(16).then((live) => (live ? tick() : resolve()));
        else resolve();
      };
      void this.wait(16).then((live) => (live ? tick() : resolve()));
    });
  }

  /** The board's bottom-center status line (pyramid's win/lose text, hearts'
   *  turn prompt). Empty string hides nothing — it's just empty text. */
  setStatus(text: string): void {
    if (!this.statusView) {
      if (!text) return;
      this.statusView = new CardStatus();
      this.child(this.statusView);
    }
    this.statusView.text(text);
  }

  // ── internals ──

  private makeCard(spec: CardSpec): TCard {
    const view = new CardView(spec, (cardId, sample) => this.pointerDown(cardId, sample));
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

  private isLive(c: TCard): boolean {
    return this.tCards.get(c.id) === c && c.view.lifecycle !== "disposed";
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
    if (this.reducedMotion()) return Promise.resolve();
    const dx = fromX - toX;
    const dy = fromY - toY;
    if (dx === 0 && dy === 0) return Promise.resolve();
    return (async () => {
      c.view.translate(dx, dy);
      c.view.flush();
      if (!(await this.wait(0))) return;
      if (!this.isLive(c)) return;
      c.view.motion(["transform"], ms, "ease-out").translate(0, 0);
      await this.wait(ms);
    })();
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

  private pointerDown(id: CardId, p: PointerSample): boolean {
    if (p.button !== 0) return false;
    const found = this.lookup(id);
    if (!found) return false;
    // A drop the game never answered goes back before a new gesture.
    if (this.dropped) this.rejectMove();
    const tap: CardTap = { card: id, pile: found.pile.id, index: found.idx };
    this.pressFn?.(tap);
    const now = this.requireEnvironment().services.scheduler.now();
    if (!this.dragRequestFn) {
      // Not draggable but tappable (pyramid matches, auto-place taps).
      this.tapOnly = { startX: p.clientX, startY: p.clientY, startedAt: now, found: tap };
      return false;
    }
    this.press = {
      pointerId: p.pointerId,
      startX: p.clientX,
      startY: p.clientY,
      startedAt: now,
      x: p.clientX,
      y: p.clientY,
      moved: false,
      found: tap,
      from: found.pile,
    };
    this.capturePointer(p.pointerId);
    // The game answers with dragCards(): at once, or (a script) later.
    this.dragRequestFn(tap);
    return true;
  }

  /** Lifts the dragged cards past the threshold and moves them with the
   *  pointer. */
  private dragTo(x: number, y: number): void {
    const d = this.drag;
    if (!d) return;
    const dx = x - d.startX;
    const dy = y - d.startY;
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

  private pointerMove(p: PointerSample): void {
    if (this.tapOnly) {
      if (
        Math.hypot(p.clientX - this.tapOnly.startX, p.clientY - this.tapOnly.startY) >
        DRAG_THRESHOLD
      ) {
        this.tapOnly = null;
      }
    }
    const press = this.press;
    if (press && p.pointerId === press.pointerId) {
      press.x = p.clientX;
      press.y = p.clientY;
      if (Math.hypot(p.clientX - press.startX, p.clientY - press.startY) > DRAG_THRESHOLD)
        press.moved = true;
      return;
    }
    const d = this.drag;
    if (!d || p.pointerId !== d.pointerId) return;
    this.dragTo(p.clientX, p.clientY);
  }

  private pointerUp(p: PointerSample): void {
    if (this.tapOnly) {
      const t = this.tapOnly;
      this.tapOnly = null;
      const moved = Math.hypot(p.clientX - t.startX, p.clientY - t.startY) > DRAG_THRESHOLD;
      if (!moved && this.requireEnvironment().services.scheduler.now() - t.startedAt <= 600)
        this.handleTap(t.found);
      return;
    }
    const press = this.press;
    if (press && p.pointerId === press.pointerId) {
      // No drag was answered: a tap, unless the pointer wandered off.
      this.press = null;
      if (!press.moved) this.handleTap(press.found);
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
    const board = this.measure();
    const target = pickHitPile(this.tPiles.values(), p.clientX - board.left, p.clientY - board.top);
    if (target && target !== d.from && this.moveFn) {
      // A proposal: the cards stay where they were dropped until the game
      // commits (moveCards) or refuses (rejectMove).
      this.dropped = { cards: d.cards, startPos: d.startPos };
      this.moveFn({ cards: d.cards.map((c) => c.id), from: d.from.id, to: target.id });
      return;
    }
    // Dropped nowhere (or back on its own pile): snap back (z stays lifted
    // until the next relayout — classic behavior).
    for (let i = 0; i < d.cards.length; i++) {
      const r = d.startPos[i];
      this.setCardPos(d.cards[i], r.x, r.y);
    }
  }

  private pointerCancel(): void {
    this.tapOnly = null;
    this.press = null;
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
    const now = this.requireEnvironment().services.scheduler.now();
    const isDouble = now - this.lastTapTime < DOUBLE_TAP_MS && this.lastTapCardId === found.card;
    this.lastTapTime = now;
    this.lastTapCardId = found.card;
    if (isDouble && this.doubleTapFn) this.doubleTapFn(found);
    else this.tapFn?.(found);
  }
}
