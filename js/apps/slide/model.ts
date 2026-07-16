// Pure data helpers for a Slide stack. No DOM, no async, no VFS.
//
// v2 schema: stacks have a `backgrounds` array; each card has a `bgId`
// pointing into it. v1 stacks (no `backgrounds`) migrate on parse by
// creating one empty background and assigning every card to it.

import { SlideStack } from "./slide-window";

import { SlideStack } from "./slide-window";

import { SlideStack } from "./slide-window";

import { SlideStack } from "./slide-window";

import { SlideStack } from "./slide-window";

import { SlideStack, SlideCard } from "./slide-window";

import { SlideStack } from "./slide-window";

const DEFAULT_W = 640;
const DEFAULT_H = 400;
const rand = () => Math.random().toString(36).slice(2, 10);

// Card-entry visual effects. Pure data — play/present map these ids to
// Web Animations in transition.js. Stored per-card as `card.transition`.
export const TRANSITIONS = [
  { id: "none", label: "None" },
  { id: "dissolve", label: "Dissolve" },
  { id: "wipe", label: "Wipe" },
  { id: "iris", label: "Iris" },
];
const TRANSITION_IDS = new Set(TRANSITIONS.map((t) => t.id));
export function isTransition(id: string) {
  return typeof id === "string" && TRANSITION_IDS.has(id);
}

export function newBackground() {
  return { id: "bg-" + rand(), paint: "", objects: [] };
}

export function newCard(bgId: string) {
  return { id: "card-" + rand(), bgId, transition: "none", paint: "", objects: [] };
}

export function newStack() {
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

export function parseStack(body: string) {
  let raw;
  try {
    raw = typeof body === "string" ? JSON.parse(body) : body;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return newStack();

  // Backgrounds: migrate v1 (no `backgrounds`) by creating one empty bg.
  let backgrounds =
    Array.isArray(raw.backgrounds) && raw.backgrounds.length
      ? raw.backgrounds.map(normalizeBackground)
      : [newBackground()];

  // Cards: every card needs a valid bgId pointing into backgrounds.
  // If missing or stale, fall back to the first bg.
  const validBgIds = new Set(backgrounds.map((b: { id: any; }) => b.id));
  const fallbackBgId = backgrounds[0].id;
  const cards =
    Array.isArray(raw.cards) && raw.cards.length
      ? raw.cards.map((c: any) => normalizeCard(c, validBgIds, fallbackBgId))
      : [newCard(fallbackBgId)];

  return {
    version: 2,
    width: Number.isFinite(raw.width) ? raw.width : DEFAULT_W,
    height: Number.isFinite(raw.height) ? raw.height : DEFAULT_H,
    current: clamp(raw.current ?? 0, 0, cards.length - 1),
    backgrounds,
    cards,
  };
}

function normalizeBackground(b: { id: any; paint: any; objects: any[]; }) {
  return {
    id: typeof b?.id === "string" ? b.id : "bg-" + rand(),
    paint: typeof b?.paint === "string" ? b.paint : "",
    objects: Array.isArray(b?.objects) ? b.objects.filter(isValidObject) : [],
  };
}

function normalizeCard(c: { bgId: any; id: any; transition: any; paint: any; objects: any[]; }, validBgIds: Set<unknown>, fallbackBgId: any) {
  const bgId = typeof c?.bgId === "string" && validBgIds.has(c.bgId) ? c.bgId : fallbackBgId;
  return {
    id: typeof c?.id === "string" ? c.id : "card-" + rand(),
    bgId,
    transition: isTransition(c?.transition) ? c.transition : "none",
    paint: typeof c?.paint === "string" ? c.paint : "",
    objects: Array.isArray(c?.objects) ? c.objects.filter(isValidObject) : [],
  };
}

function isValidObject(o: { kind: string; x: unknown; y: unknown; w: unknown; h: unknown; }) {
  return (
    o &&
    typeof o === "object" &&
    (o.kind === "text" || o.kind === "button" || o.kind === "image" || o.kind === "shape") &&
    Number.isFinite(o.x) &&
    Number.isFinite(o.y) &&
    Number.isFinite(o.w) &&
    Number.isFinite(o.h)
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
export function currentBg(stack: { cards: { [x: string]: any; }; current: string | number; backgrounds: any[]; }) {
  const card = stack.cards[stack.current];
  return stack.backgrounds.find((b: { id: any; }) => b.id === card.bgId) ?? stack.backgrounds[0];
}

export function bgForCard(stack: SlideStack, card: SlideCard) {
  return stack.backgrounds.find((b: { id: any; }) => b.id === card.bgId) ?? stack.backgrounds[0];
}

export function addCardAfter(stack: SlideStack, index: number) {
  // Adjacency rule: new card inherits the current card's bgId.
  const card = newCard(stack.cards[index].bgId);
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
export function cleanupOrphanBgs(stack: { backgrounds: any[]; cards: any[]; }) {
  if (stack.backgrounds.length <= 1) return;
  const used = new Set(stack.cards.map((c: { bgId: any; }) => c.bgId));
  stack.backgrounds = stack.backgrounds.filter((b: { id: unknown; }) => used.has(b.id));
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
  const card = stack.cards[cardIndex];
  if (!card) return;
  if (!stack.backgrounds.some((b: { id: any; }) => b.id === bgId)) return;
  card.bgId = bgId;
  cleanupOrphanBgs(stack);
}

export function duplicateCard(stack: SlideStack, index: number) {
  const src = stack.cards[index];
  const clone = {
    id: "card-" + rand(),
    bgId: src.bgId,
    transition: src.transition || "none",
    paint: src.paint,
    objects: src.objects.map((o: any) => ({ ...o, id: "obj-" + rand() })),
  };
  stack.cards.splice(index + 1, 0, clone);
  stack.current = index + 1;
  return clone;
}

function clamp(n: unknown, lo: number, hi: number) {
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}
