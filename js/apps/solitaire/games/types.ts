// games/types.ts — shared domain shapes + a typed seam over the untyped
// card-engine (deck/pile/card-el/dnd/anim/sfx/persist) for the four
// Solitaire variants (klondike/freecell/spider/pyramid.ts). Mirrors hearts.ts's
// approach (#602 — PR-B4a): card-engine stays .js/untyped (out of scope for
// this port; see .claude/rules/gui-apps.md's `.hostEl()` driver seam), so each
// raw import is wrapped ONCE here with a concrete signature instead of
// `any` leaking into every game's logic. This file is a DOM-typed driver
// unit (registered in tsconfig.drivers.json + .oxlintrc.json's driver
// override, zero `any`) shared by the four game drivers — one copy of the
// Card/Pile/GameCtx vocabulary instead of four.

import {
  makeDeck as makeDeckRaw,
  makeDecks as makeDecksRaw,
  shuffle as shuffleRaw,
  isRed as isRedRaw,
  SUITS as SUITS_RAW,
} from "../../../card-engine/deck.ts";
import {
  makePile as makePileRaw,
  pushCard as pushCardRaw,
  topCard as topCardRaw,
  relayout as relayoutRaw,
  relayoutAll as relayoutAllRaw,
  animateToSlot as animateToSlotRaw,
} from "../../../card-engine/pile.ts";
import {
  makeCardEl as makeCardElRaw,
  setFaceUp as setFaceUpRaw,
  CARD_W as CARD_W_RAW,
  CARD_H as CARD_H_RAW,
} from "../../../card-engine/card-el.ts";
import { makeDnd as makeDndRaw } from "../../../card-engine/dnd.ts";
import {
  flipCard as flipCardRaw,
  winWaterfall as winWaterfallRaw,
  staggerSequence as staggerSequenceRaw,
  moveTo as moveToRaw,
  fadeOut as fadeOutRaw,
  MOVE_MS,
} from "../../../card-engine/anim.ts";
import { play as sfxRaw } from "../../../card-engine/sfx.ts";
import { getMeta as getMetaRaw, setMeta as setMetaRaw } from "../../../card-engine/persist.ts";

// ── Domain types ──────────────────────────────────────────────────────

export type Suit = "♠" | "♥" | "♦" | "♣";

export interface Card {
  id: string;
  suit: Suit;
  rank: number; // 1..13 (1 = Ace, 11 = J, 12 = Q, 13 = K)
  faceUp: boolean;
}

// Serialized shapes (id/suit/rank only — faceUp is carried separately where
// a game needs it; Pyramid's snapshot() omits faceUp entirely).
export interface CardSnap {
  id: string;
  suit: Suit;
  rank: number;
  faceUp: boolean;
}
export interface CardBase {
  id: string;
  suit: Suit;
  rank: number;
}

export type PileType =
  | "stock"
  | "waste"
  | "tableau"
  | "foundation"
  | "cell"
  | "pyramid"
  | "hand"
  | "trick";

export interface Pile {
  id: string;
  type: PileType;
  el: HTMLElement;
  fan: number;
  fanX: number;
  cards: Card[];
  x: number;
  y: number;
  maxHeight?: number;
}

// ── The GameModule contract every variant implements ────────────────────
// (previously private to solitaire-window.ts; hoisted here so the four
// variants can genuinely `import type` and structurally satisfy it, and
// solitaire-window.ts imports the same definitions rather than keeping a
// second copy.)

export interface GameHistory {
  commit(snapshot: unknown): void;
  undo(): unknown;
  canUndo(): boolean;
  clear(): void;
  size(): number;
}

export interface GameCtx {
  history: GameHistory;
  markDirty?(): void;
  onWin?(): void;
  onLose?(): void;
  restore: unknown;
}

export interface GameHandle {
  serialize(): unknown;
  unmount(): void;
  newGame(): void;
  canUndo?(): boolean;
  undo?(): boolean;
  getDifficulty?(): number;
  setDifficulty?(n: number): void;
}

export interface GameModule {
  MIN_W?: number;
  MIN_H?: number;
  mount(board: HTMLElement, ctx: GameCtx): GameHandle;
}

// ── card-engine seam (untyped .js modules, wrapped once here) ──────────

export function makeDeck(deckIdx = 0): Card[] {
  return makeDeckRaw(deckIdx) as Card[];
}
export function makeDecks(count: number, suits: Suit[]): Card[] {
  return makeDecksRaw(count, suits) as Card[];
}
export function shuffle<T>(arr: T[]): T[] {
  return shuffleRaw(arr) as T[];
}
export function isRed(card: Card): boolean {
  return isRedRaw(card) as boolean;
}
export const SUITS = SUITS_RAW as Suit[];

export interface PileOpts {
  id: string;
  type: PileType;
  x: number;
  y: number;
  fan?: number;
  fanX?: number;
  label?: string;
  labelIcon?: string;
}
export function makePile(opts: PileOpts): Pile {
  return makePileRaw(opts) as Pile;
}
export function pushCard(pile: Pile, card: Card, board: HTMLElement): void {
  pushCardRaw(pile, card, board);
}
export function topCard(pile: Pile): Card | null {
  return topCardRaw(pile) as Card | null;
}
export function relayout(pile: Pile): void {
  relayoutRaw(pile);
}
export function relayoutAll(piles: Record<string, Pile>): void {
  relayoutAllRaw(piles);
}
export function animateToSlot(pile: Pile, index: number): Promise<void> {
  return animateToSlotRaw(pile, index, MOVE_MS) as Promise<void>;
}

export const CARD_W: number = CARD_W_RAW;
export const CARD_H: number = CARD_H_RAW;
export function makeCardEl(card: Card): HTMLElement {
  return makeCardElRaw(card) as HTMLElement;
}
export function setFaceUp(el: HTMLElement, card: Card, faceUp: boolean): void {
  setFaceUpRaw(el, card, faceUp);
}

export interface DndOpts {
  board: HTMLElement;
  getPiles(): Record<string, Pile>;
  canDrag(card: Card, pile: Pile, idx: number): Card[] | null;
  canDrop(picks: Card[], fromPile: Pile, toPile: Pile): boolean;
  onCommit(picks: Card[], fromPile: Pile, toPile: Pile): void;
  onTap?(card: Card, pile: Pile, idx: number): void;
  onDoubleTap?(card: Card, pile: Pile, idx: number): void;
  onStockClick?(pile: Pile): void;
}
export interface Dnd {
  attach(): void;
  detach(): void;
}
export function makeDnd(opts: DndOpts): Dnd {
  return makeDndRaw(opts) as Dnd;
}

export function flipCard(el: HTMLElement, doSwap: () => void): Promise<void> {
  return flipCardRaw(el, doSwap) as Promise<void>;
}
export function winWaterfall(boardEl: HTMLElement, cardEls: HTMLElement[]): Promise<void> {
  return winWaterfallRaw(boardEl, cardEls) as Promise<void>;
}
export function staggerSequence(
  n: number,
  step: (i: number) => void,
  stagger?: number,
): () => void {
  return staggerSequenceRaw(n, step, stagger) as () => void;
}
export function moveTo(el: HTMLElement, toX: number, toY: number): Promise<void> {
  return moveToRaw(el, toX, toY) as Promise<void>;
}
export function fadeOut(el: HTMLElement): Promise<void> {
  return fadeOutRaw(el) as Promise<void>;
}

export function sfx(cue: string): void {
  sfxRaw(cue);
}

export interface CardsMeta {
  lastGame: string;
  spiderSuits: number;
  stats: Record<string, unknown>;
}
export function getMeta(): CardsMeta {
  return getMetaRaw() as CardsMeta;
}
export function setMeta(patch: Partial<CardsMeta>): CardsMeta {
  return setMetaRaw(patch) as CardsMeta;
}
