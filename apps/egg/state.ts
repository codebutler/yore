// Egg state: shape, defaults, persistence, pub/sub.
//
// One JSON blob in localStorage. Floats for the stats that decay
// continuously (hungerF, happyF); display values are floor().
// `discipline` is hidden from the user but visible in the stats screen
// and affects evolution branching.
//
// Subscribers are notified after any mutate(...) call so the render layer
// and alerts module can react without polling.
//
// Storage key kept as the historical `yore-tama-state` so existing pets
// survive the rename.

import { storage } from "../../../sdk/system/prefs/app-state.ts";

export const STATE_KEY = "yore-tama-state";

export interface EggState {
  bornAt: number;
  lastTick: number;
  stage: string;
  species: string;
  careMistakes: number;
  hungerF: number;
  happyF: number;
  discipline: number;
  weight: number;
  poops: number;
  sickness: boolean;
  asleep: boolean;
  lightsOn: boolean;
  attention: string | null; // 'hunger' | 'happy' | 'poop' | 'sick' | 'misbehaved' | null
  deathCause: string | null;
  // Tracking timers for "stat has been 0 for too long" — milliseconds at
  // which the stat first hit 0; null when not currently zero.
  hungerZeroSince: number | null;
  happyZeroSince: number | null;
  sickSince: number | null;
  // Last time we randomly decided whether to poop / get sick. Keeps the
  // probabilities frame-rate-independent.
  lastPoopRoll: number;
  lastSickRoll: number;
}

// Default initial state — an egg, just laid, fully content.
export function newEggState(now: number): EggState {
  return {
    bornAt: now,
    lastTick: now,
    stage: "egg",
    species: "egg",
    careMistakes: 0,
    hungerF: 4,
    happyF: 4,
    discipline: 50,
    weight: 5,
    poops: 0,
    sickness: false,
    asleep: false,
    lightsOn: true,
    attention: null,
    deathCause: null,
    hungerZeroSince: null,
    happyZeroSince: null,
    sickSince: null,
    lastPoopRoll: now,
    lastSickRoll: now,
  };
}

let current: EggState | null = null;
const subscribers = new Set<(state: EggState | null) => void>();

export function getState(): EggState | null {
  if (current) return current;
  const raw = storage.getJson(STATE_KEY, null);
  if (raw && typeof raw === "object" && typeof raw.bornAt === "number") {
    current = raw;
  }
  return current;
}

export function hasState() {
  return getState() !== null;
}

// Replace the entire state object. Used by sim.js after a tick() pass.
export function setState(next: EggState) {
  current = next;
  storage.setJson(STATE_KEY, next);
  notify();
}

// Convenience: read-modify-write. fn(state) may return a new object or
// mutate the passed object in place — we persist whichever survives.
export function mutate(fn: (s: EggState) => EggState | void) {
  const s = getState();
  if (!s) return;
  const ret = fn(s);
  setState(ret || s);
}

export function clearState() {
  current = null;
  storage.remove(STATE_KEY);
  notify();
}

export function subscribe(fn: (state: EggState | null) => void) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

function notify() {
  for (const fn of subscribers) {
    try {
      fn(current);
    } catch (e) {
      console.error("[Egg] subscriber threw:", e);
    }
  }
}

// ── Display accessors ──────────────────────────────────────────────────
// Render and UI code reads stats through these so the float→int rounding
// rule lives in one place.
export function displayHunger(s: { hungerF: number }) {
  return Math.max(0, Math.min(4, Math.floor(s.hungerF)));
}
export function displayHappy(s: { happyF: number }) {
  return Math.max(0, Math.min(4, Math.floor(s.happyF)));
}
