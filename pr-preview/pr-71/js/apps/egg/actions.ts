// Care actions — the pure state transforms behind the LCD action icons (v1
// menu.js do*). Each takes the current state and returns the next state (or the
// same object when the action is a no-op / refused). The UI shell dispatches into
// these on a button press, then persists + re-renders. Randomness (medicine cure
// chance) is injected for deterministic tests. Sounds are deferred until
// pc-os/audio lands (v1 played munch / etc. here).

import type { EggState } from "./state.ts";

/** The icon-strip actions that mutate the pet. */
export type ActionId = "meal" | "snack" | "light" | "med" | "clean" | "ack" | "discipline";

function busy(s: EggState): boolean {
  return s.stage === "egg" || s.stage === "dead" || s.asleep;
}

/** Feed a meal: +2 hunger, +1 weight. Refused (→ careMistake) when full/overweight. */
export function applyMeal(s: EggState): EggState {
  if (busy(s)) return s;
  if (s.hungerF >= 4 || s.weight >= 90) return { ...s, careMistakes: s.careMistakes + 1 };
  return {
    ...s,
    hungerF: Math.min(4, s.hungerF + 2),
    weight: s.weight + 1,
    hungerZeroSince: null,
    attention: s.attention === "hunger" ? null : s.attention,
  };
}

/** Feed a snack: +1 happy, +2 weight, −2 discipline (indulgent). */
export function applySnack(s: EggState): EggState {
  if (busy(s)) return s;
  return {
    ...s,
    happyF: Math.min(4, s.happyF + 1),
    weight: s.weight + 2,
    discipline: Math.max(0, s.discipline - 2),
    happyZeroSince: null,
    attention: s.attention === "happy" ? null : s.attention,
  };
}

/** Toggle the room light (no-op as an egg / when dead). */
export function applyLights(s: EggState): EggState {
  if (s.stage === "egg" || s.stage === "dead") return s;
  return { ...s, lightsOn: !s.lightsOn };
}

/** Administer medicine: 60% chance per dose to cure sickness. */
export function applyMedicine(s: EggState, rng: () => number = Math.random): EggState {
  if (s.stage === "egg" || s.stage === "dead" || !s.sickness) return s;
  if (rng() < 0.6) {
    return { ...s, sickness: false, sickSince: null, attention: s.attention === "sick" ? null : s.attention };
  }
  return s;
}

/** Flush one pile of poop. */
export function applyClean(s: EggState): EggState {
  if (s.poops <= 0) return s;
  return {
    ...s,
    poops: Math.max(0, s.poops - 1),
    attention: s.attention === "poop" && s.poops <= 1 ? null : s.attention,
  };
}

/** Acknowledge: silence the attention flag without fixing the underlying need. */
export function applyAcknowledge(s: EggState): EggState {
  return s.attention ? { ...s, attention: null } : s;
}

/** Scold: +discipline when the pet wasn't asking for anything; −discipline +
 *  careMistake when it had a real need (you misread it). */
export function applyDiscipline(s: EggState): EggState {
  if (busy(s)) return s;
  const wasNeedy = s.attention != null && s.attention !== "misbehaved";
  return wasNeedy
    ? { ...s, discipline: Math.max(0, s.discipline - 10), careMistakes: s.careMistakes + 1 }
    : {
        ...s,
        discipline: Math.min(100, s.discipline + 5),
        attention: s.attention === "misbehaved" ? null : s.attention,
      };
}

/** Dispatch a care action by id. */
export function applyAction(s: EggState, id: ActionId, rng: () => number = Math.random): EggState {
  switch (id) {
    case "meal": return applyMeal(s);
    case "snack": return applySnack(s);
    case "light": return applyLights(s);
    case "med": return applyMedicine(s, rng);
    case "clean": return applyClean(s);
    case "ack": return applyAcknowledge(s);
    case "discipline": return applyDiscipline(s);
  }
}
