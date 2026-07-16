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
// Storage key kept as the historical `cb-tama-state` so existing pets
// survive the rename.

import { storage } from "../../app-state.js";

export const STATE_KEY = "cb-tama-state";

// Default initial state — an egg, just laid, fully content.
export function newEggState(now: number) {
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
    attention: null, // 'hunger' | 'happy' | 'poop' | 'sick' | 'misbehaved' | null
    deathCause: null,
    // Tracking timers for "stat has been 0 for too long" — milliseconds at
    // which the stat first hit 0; null when not currently zero.
    hungerZeroSince: null,
    happyZeroSince: null,
    sickSince: null,
    // Last time we randomly decided whether to poop / get sick. Keeps the
    // probabilities frame-rate-independent.
    lastPoopRoll: now,
    lastSickRoll: now,
  };
}

let current: null = null;
const subscribers = new Set();

export function getState() {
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
export function setState(next: {
        bornAt: any; lastTick: any; stage: string; species: string; careMistakes: number; hungerF: number; happyF: number; discipline: number; weight: number; poops: number; sickness: boolean; asleep: boolean; lightsOn: boolean; attention: any; // 'hunger' | 'happy' | 'poop' | 'sick' | 'misbehaved' | null
        deathCause: any;
        // Tracking timers for "stat has been 0 for too long" — milliseconds at
        // which the stat first hit 0; null when not currently zero.
        hungerZeroSince: any; happyZeroSince: any; sickSince: any;
        // Last time we randomly decided whether to poop / get sick. Keeps the
        // probabilities frame-rate-independent.
        lastPoopRoll: any; lastSickRoll: any;
    }) {
  current = next;
  storage.setJson(STATE_KEY, next);
  notify();
}

// Convenience: read-modify-write. fn(state) may return a new object or
// mutate the passed object in place — we persist whichever survives.
export function mutate(fn: { (s: { happyF: number; weight: number; }): { happyF: number; weight: number; happyZeroSince: any; } | { happyF: number; weight: number; }; (s: { careMistakes: number; }): { careMistakes: number; }; (s: { hungerF: number; weight: number; attention: string; }): { hungerF: number; weight: number; hungerZeroSince: any; attention: string; }; (s: { happyF: number; weight: number; discipline: number; attention: string; }): { happyF: number; weight: number; discipline: number; happyZeroSince: any; attention: string; }; (s: { lightsOn: any; }): { lightsOn: boolean; }; (s: { attention: string; }): { sickness: boolean; sickSince: any; attention: string; }; (s: { poops: number; attention: string; }): { poops: number; attention: string; }; (s: any): any; (s: { discipline: number; careMistakes: number; attention: string; }): { discipline: number; careMistakes: number; attention: string; }; (arg0: any): any; }) {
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

export function subscribe(fn: unknown) {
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
export function displayHunger(s: { weight?: any; bornAt?: number; hungerF?: any; }) {
  return Math.max(0, Math.min(4, Math.floor(s.hungerF)));
}
export function displayHappy(s: { weight?: any; bornAt?: number; happyF?: any; }) {
  return Math.max(0, Math.min(4, Math.floor(s.happyF)));
}
