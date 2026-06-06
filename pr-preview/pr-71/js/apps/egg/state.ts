// Egg (virtual pet) domain model — the pure state shape + its derived accessors.
// No DOM, no host, no persistence: the v2 app owns storage (pc-os/storage) and
// the reactive signal; this module is the data the simulation operates on, so it
// stays bun-testable in isolation.
//
// `hungerF`/`happyF` are floats that decay continuously; the displayed 0–4 value
// is floor()ed (one rounding rule, here). `discipline` is hidden from the LCD but
// shown in the stats screen and steers evolution branching.

/** Lifecycle stages, in order; "dead" is terminal (a tombstone before re-hatch). */
export type Stage = "egg" | "baby" | "child" | "teen" | "adult" | "senior" | "dead";

/** What the pet wants right now (drives the LCD "!" + the tray attention dot). */
export type Attention = "hunger" | "happy" | "poop" | "sick" | "misbehaved" | null;

/** The full persisted pet state. Fields added on transition (stageEnteredAt,
 *  deathAt, …) are optional so a freshly-laid egg validates. */
export interface EggState {
  bornAt: number;
  lastTick: number;
  stage: Stage;
  /** Sprite form for the current stage (egg / baby / teen-round / adult-good …). */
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
  attention: Attention;
  deathCause: string | null;
  /** Epoch ms at which a vital stat first hit 0; null when not currently zero. */
  hungerZeroSince: number | null;
  happyZeroSince: number | null;
  sickSince: number | null;
  /** Last time we rolled poop / sickness — keeps the odds frame-rate-independent. */
  lastPoopRoll: number;
  lastSickRoll: number;
  // Transition bookkeeping (set as the pet ages / dies).
  stageEnteredAt?: number;
  seniorEnteredAt?: number;
  deathAt?: number;
  deathStageReached?: Stage;
}

/** A past pet recorded in the graveyard when a new egg replaces it. */
export interface GraveyardPet {
  bornAt: number;
  diedAt: number;
  stage: Stage;
  species: string;
  cause: string;
}

/** Domain events a tick can emit — the realm-safe replacement for v1's
 *  dynamic-import side effects (sounds/graveyard). The app layer maps them to
 *  pc-os/audio (silent for now), graveyard persistence, and alerts. */
export type EggEvent =
  | { type: "hatch" }
  | { type: "death"; cause: string; stageReached: Stage }
  | { type: "graveyard"; pet: GraveyardPet };

/** A freshly-laid, fully-content egg. */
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

/** Displayed hunger meter (0–4), floored from the continuous float. */
export function displayHunger(s: EggState): number {
  return Math.max(0, Math.min(4, Math.floor(s.hungerF)));
}

/** Displayed happiness meter (0–4), floored from the continuous float. */
export function displayHappy(s: EggState): number {
  return Math.max(0, Math.min(4, Math.floor(s.happyF)));
}
