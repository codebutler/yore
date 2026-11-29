// Pure data helpers for a Slide stack. No DOM, no async, no VFS.
//
// v2 schema: stacks have a `backgrounds` array; each card has a `bgId`
// pointing into it. v1 stacks (no `backgrounds`) migrate on parse by
// creating one empty background and assigning every card to it.

import type { SlideStack, SlideCard, SlideBackground, SlideObj } from "./slide-types.ts";
import { itemAt } from "../../sdk/std/array.ts";

const DEFAULT_W = 640;
const DEFAULT_H = 400;
const rand = () => Math.random().toString(36).slice(2, 10);

// Loose shapes for JSON straight off JSON.parse (genuinely dynamic/untrusted
// data — every field optional, narrowed with typeof/Array.isArray below
// before it's trusted as a real Slide{Stack,Card,Background,Obj}).
interface RawStack {
  backgrounds?: unknown[];
  cards?: unknown[];
  width?: unknown;
  height?: unknown;
  current?: unknown;
}
interface RawBackground {
  id?: unknown;
  paint?: unknown;
  objects?: unknown[];
}
interface RawCard {
  id?: unknown;
  bgId?: unknown;
  transition?: unknown;
  paint?: unknown;
  objects?: unknown[];
}
interface RawObj {
  kind?: unknown;
  x?: unknown;
  y?: unknown;
  w?: unknown;
  h?: unknown;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

// Card-entry visual effects. Pure data — play/present map these ids to
// Web Animations in transition.js. Stored per-card as `card.transition`.
export const TRANSITIONS = [
  { id: "none", label: "None" },
  { id: "dissolve", label: "Dissolve" },
  { id: "wipe", label: "Wipe" },
  { id: "iris", label: "Iris" },
];
const TRANSITION_IDS = new Set(TRANSITIONS.map((t) => t.id));
export function isTransition(id: unknown): id is string {
  return typeof id === "string" && TRANSITION_IDS.has(id);
}

export function newBackground(): SlideBackground {
  return { id: "bg-" + rand(), paint: "", objects: [] };
}

export function newCard(bgId: string | undefined): SlideCard {
  return { id: "card-" + rand(), bgId, transition: "none", paint: "", objects: [] };
}

export function newStack(): SlideStack {
  const bg = newBackground();
  return {
    version: 2,
    width: DEFAULT_W,
    height: DEFAULT_H,
    current: 0,
    backgrounds: [bg],
    cards: [newCard(bg.id)],
  };
}

export function parseStack(body: string): SlideStack {
  let raw: unknown;
  try {
    raw = typeof body === "string" ? JSON.parse(body) : body;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return newStack();
  const r = raw as RawStack;

  // Backgrounds: migrate v1 (no `backgrounds`) by creating one empty bg.
  const backgrounds: SlideBackground[] =
    Array.isArray(r.backgrounds) && r.backgrounds.length
      ? r.backgrounds.map(normalizeBackground)
      : [newBackground()];

  // Cards: every card needs a valid bgId pointing into backgrounds.
  // If missing or stale, fall back to the first bg.
  const validBgIds = new Set(backgrounds.map((b) => b.id));
  const firstBackground = backgrounds[0];
  if (!firstBackground) throw new Error("A slide stack must have a background");
  const fallbackBgId = firstBackground.id;
  const cards: SlideCard[] =
    Array.isArray(r.cards) && r.cards.length
      ? r.cards.map((c) => normalizeCard(c, validBgIds, fallbackBgId))
      : [newCard(fallbackBgId)];

  return {
    version: 2,
    width: isFiniteNumber(r.width) ? r.width : DEFAULT_W,
    height: isFiniteNumber(r.height) ? r.height : DEFAULT_H,
    current: clamp(r.current ?? 0, 0, cards.length - 1),
    backgrounds,
    cards,
  };
}

function normalizeBackground(b: unknown): SlideBackground {
  const raw = (b ?? {}) as RawBackground;
  return {
    id: typeof raw.id === "string" ? raw.id : "bg-" + rand(),
    paint: typeof raw.paint === "string" ? raw.paint : "",
    objects: Array.isArray(raw.objects) ? raw.objects.filter(isValidObject) : [],
  };
}

function normalizeCard(c: unknown, validBgIds: Set<string>, fallbackBgId: string): SlideCard {
  const raw = (c ?? {}) as RawCard;
  const bgId = typeof raw.bgId === "string" && validBgIds.has(raw.bgId) ? raw.bgId : fallbackBgId;
  return {
    id: typeof raw.id === "string" ? raw.id : "card-" + rand(),
    bgId,
    transition: isTransition(raw.transition) ? raw.transition : "none",
    paint: typeof raw.paint === "string" ? raw.paint : "",
    objects: Array.isArray(raw.objects) ? raw.objects.filter(isValidObject) : [],
  };
}

function isValidObject(o: unknown): o is SlideObj {
  if (!o || typeof o !== "object") return false;
  const r = o as RawObj;
  return (
    (r.kind === "text" || r.kind === "button" || r.kind === "image" || r.kind === "shape") &&
    isFiniteNumber(r.x) &&
    isFiniteNumber(r.y) &&
    isFiniteNumber(r.w) &&
    isFiniteNumber(r.h)
  );
}

export function serializeStack(stack: SlideStack) {
  return JSON.stringify(stack);
}

export function newObject(kind: string, props = {}) {
  const base = { id: "obj-" + rand(), kind, x: 0, y: 0, w: 100, h: 30 };
  if (kind === "text") return { ...base, content: "", ...props };
  if (kind === "button")
    return { ...base, label: "Button", link: { kind: "rel", dir: "next" }, ...props };
  if (kind === "image") return { ...base, src: "", ...props };
  if (kind === "shape")
    return {
      ...base,
      h: 100,
      shape: "rect",
      stroke: "#000000",
      strokeWidth: 2,
      fill: "none",
      ...props,
    };
  throw new Error("unknown object kind: " + kind);
}

// Background of the currently-visible card. Always returns a bg
// (parseStack guarantees at least one bg + every card has a valid bgId).
// Resize the whole stack. Objects keep their coordinates; whatever now falls
// outside the card is clipped, as it always was, and comes back if the card
// grows again. Returns false when the size is unchanged.
export function resizeStack(stack: SlideStack, width: number, height: number): boolean {
  const w = Math.round(width);
  const h = Math.round(height);
  if (!(w > 0 && h > 0) || (w === stack.width && h === stack.height)) return false;
  stack.width = w;
  stack.height = h;
  return true;
}

export function currentBg(stack: SlideStack): SlideBackground {
  const card = stack.cards[stack.current];
  if (!card) throw new RangeError(`Slide index ${String(stack.current)} is out of range`);
  const background = stack.backgrounds.find((b) => b.id === card.bgId) ?? stack.backgrounds[0];
  if (!background) throw new Error("A slide stack must have a background");
  return background;
}

export function bgForCard(stack: SlideStack, card: SlideCard): SlideBackground {
  const background = stack.backgrounds.find((b) => b.id === card.bgId) ?? stack.backgrounds[0];
  if (!background) throw new Error("A slide stack must have a background");
  return background;
}

export function addCardAfter(stack: SlideStack, index: number) {
  // Adjacency rule: new card inherits the current card's bgId.
  const source = stack.cards[index];
  if (!source) throw new RangeError(`Slide index ${String(index)} is out of range`);
  const card = newCard(source.bgId);
  stack.cards.splice(index + 1, 0, card);
  stack.current = index + 1;
  return card;
}

// Create a new background AND a new card pointing to it, inserted
// after `index`. This is the user-visible "New Background" action.
export function addBackgroundAfter(stack: SlideStack, index: number) {
  const bg = newBackground();
  stack.backgrounds.push(bg);
  const card = newCard(bg.id);
  stack.cards.splice(index + 1, 0, card);
  stack.current = index + 1;
  return { bg, card };
}

export function deleteCard(stack: SlideStack, index: number) {
  if (stack.cards.length <= 1) return false;
  stack.cards.splice(index, 1);
  stack.current = Math.min(stack.current, stack.cards.length - 1);
  cleanupOrphanBgs(stack);
  return true;
}

// Drop any background no card points to. Always preserves at least one
// background (we still need a target for the surviving card[s]).
export function cleanupOrphanBgs(stack: SlideStack) {
  if (stack.backgrounds.length <= 1) return;
  const used = new Set(stack.cards.map((c) => c.bgId));
  stack.backgrounds = stack.backgrounds.filter((b) => used.has(b.id));
  if (stack.backgrounds.length === 0) {
    // Defensive: should never happen given the early-return above plus
    // the card-list-not-empty invariant, but if it does, recreate one
    // empty bg and reassign every card to it.
    const bg = newBackground();
    stack.backgrounds = [bg];
    for (const c of stack.cards) c.bgId = bg.id;
  }
}

// Point an existing card at a different existing background, then drop
// any background left with no cards pointing at it. No-op if cardIndex
// or bgId is invalid.
export function assignBg(stack: SlideStack, cardIndex: number, bgId: string) {
  const card = itemAt(stack.cards, cardIndex);
  if (!card) return;
  if (!stack.backgrounds.some((b) => b.id === bgId)) return;
  card.bgId = bgId;
  cleanupOrphanBgs(stack);
}

export function duplicateCard(stack: SlideStack, index: number) {
  const src = stack.cards[index];
  if (!src) throw new RangeError(`Slide index ${String(index)} is out of range`);
  const clone = {
    id: "card-" + rand(),
    bgId: src.bgId,
    transition: src.transition || "none",
    paint: src.paint,
    objects: src.objects.map((o) => ({ ...o, id: "obj-" + rand() })),
  };
  stack.cards.splice(index + 1, 0, clone);
  stack.current = index + 1;
  return clone;
}

function clamp(n: unknown, lo: number, hi: number) {
  if (typeof n !== "number" || !Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}
