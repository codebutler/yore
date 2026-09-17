// Lifecycle: stage transitions (egg→baby→child→teen→adult→senior), death
// from neglect or old age, and the auto-rehatch into a fresh egg.
//
// Called from sim.tick() once per tick after stat decay has run. Pure-ish:
// returns a (possibly new) state object. May enqueue side effects via
// dynamic-import to sounds.js / graveyard.js — those modules are designed
// to be safe to call from here.

import { newEggState, type EggState } from "./state.ts";
import type { PetRecord } from "./graveyard.ts";
import type * as GraveyardModule from "./graveyard.ts";
import type * as SoundsModule from "./sounds.ts";

// The lifecycle layer stamps a few extra timestamp fields onto the state
// object (tombstone timing, per-stage entry times) that aren't part of the
// persisted EggState shape sim.js/state.js model — they're optional here
// since a freshly-hatched or freshly-loaded state won't have them yet.
interface LifecycleState extends EggState {
  deathAt?: number;
  deathStageReached?: string;
  seniorEnteredAt?: number;
  stageEnteredAt?: number;
}

// Target lifespan budget per stage (good care). The sim only transitions
// to the next stage once the pet has been in the current one for at least
// this many ms. The boundary timestamps are computed off `bornAt` so that
// reload after a long absence catches up properly.
const STAGE_DURATION_MS = {
  egg: 45 * 60 * 1000, // 45 min
  baby: 8 * 60 * 60 * 1000, // 8 h
  child: 24 * 60 * 60 * 1000, // 24 h
  teen: 36 * 60 * 60 * 1000, // 36 h
  adult: 60 * 60 * 60 * 1000, // 60 h
  senior: 30 * 60 * 60 * 1000, // 30 h → then dies of old age
};

const STAGE_ORDER = ["egg", "baby", "child", "teen", "adult", "senior"];

// How long the tombstone shows before a new egg drops in.
const TOMBSTONE_MS = 10_000;

// Sustained-sickness window — past this and the pet dies if not cured.
const FATAL_SICK_MS = 2 * 60 * 60 * 1000;

// Cumulative careMistakes that, combined with current zero-stat neglect,
// can kill the pet outside of senior stage.
const NEGLECT_DEATH_MISTAKES = 8;

let graveyardMod: Promise<typeof GraveyardModule> | null = null;
let soundsMod: Promise<typeof SoundsModule> | null = null;

function lazyGraveyard() {
  if (!graveyardMod) graveyardMod = import("./graveyard.ts");
  return graveyardMod;
}
function lazySounds() {
  if (!soundsMod) soundsMod = import("./sounds.ts");
  return soundsMod;
}

export function advanceLifecycle(state: LifecycleState, now: number): LifecycleState {
  let s = state;

  // ── Tombstone → fresh egg ────────────────────────────────────────────
  if (s.stage === "dead") {
    const deathAt = s.deathAt;
    if (deathAt && now - deathAt >= TOMBSTONE_MS) {
      // Record the past pet, then drop a new egg.
      const bornAt = s.bornAt;
      const deathStage = s.deathStageReached || "adult";
      const species = s.species;
      const cause = s.deathCause || "unknown";
      lazyGraveyard().then((m) =>
        m.pushPet({
          bornAt,
          diedAt: deathAt,
          stage: deathStage as PetRecord["stage"],
          species,
          cause,
        }),
      );
      lazySounds().then((m) => m.hatchJingle && m.hatchJingle());
      return newEggState(now);
    }
    return s;
  }

  // ── Death from neglect / sickness ────────────────────────────────────
  const cause = mortalCheck(s, now);
  if (cause) {
    lazySounds().then((m) => m.tombstoneToll && m.tombstoneToll());
    return {
      ...s,
      stage: "dead",
      attention: null,
      deathCause: cause,
      deathAt: now,
      deathStageReached: s.stage,
    };
  }

  // ── Stage transitions (in order) ─────────────────────────────────────
  const idx = STAGE_ORDER.indexOf(s.stage);
  if (idx < 0 || idx >= STAGE_ORDER.length - 1) {
    // Senior pets die of old age at the end of their senior window.
    if (s.stage === "senior") {
      const seniorEnter = s.seniorEnteredAt || s.bornAt;
      if (now - seniorEnter >= STAGE_DURATION_MS.senior) {
        lazySounds().then((m) => m.tombstoneToll && m.tombstoneToll());
        return {
          ...s,
          stage: "dead",
          attention: null,
          deathCause: "old age",
          deathAt: now,
          deathStageReached: "senior",
        };
      }
    }
    return s;
  }

  const stageEntered = s.stageEnteredAt || s.bornAt;
  if (now - stageEntered < STAGE_DURATION_MS[s.stage as keyof typeof STAGE_DURATION_MS]) return s;

  // Time to advance. Pick species for the new stage.
  const nextStage = STAGE_ORDER[idx + 1];
  const nextSpecies = pickSpecies(nextStage, s);
  s = { ...s, stage: nextStage, species: nextSpecies, stageEnteredAt: now };
  if (nextStage === "baby") {
    // Just hatched — give a small jingle nudge.
    lazySounds().then((m) => m.hatchJingle && m.hatchJingle());
  }
  if (nextStage === "senior") s = { ...s, seniorEnteredAt: now };
  return s;
}

// Decide if the pet has died this tick from non-aging causes.
function mortalCheck(
  s: Pick<
    EggState,
    "stage" | "sickness" | "sickSince" | "careMistakes" | "hungerZeroSince" | "happyZeroSince"
  >,
  now: number,
) {
  if (s.stage === "egg") return null;
  // Sickness untreated for >2 h is fatal.
  if (s.sickness && s.sickSince != null && now - s.sickSince > FATAL_SICK_MS) {
    return "sickness";
  }
  // Chronic neglect: high careMistakes AND currently zero in a vital stat
  // for some time.
  if (s.careMistakes >= NEGLECT_DEATH_MISTAKES) {
    const longZero = (t: number | null) => t != null && now - t > 60 * 60 * 1000;
    if (longZero(s.hungerZeroSince)) return "starvation";
    if (longZero(s.happyZeroSince)) return "sadness";
  }
  return null;
}

// Species selection per stage, driven by accumulated care quality.
// v1 has a small but recognizable branching tree.
function pickSpecies(
  stage: string,
  s: Pick<EggState, "weight" | "careMistakes" | "discipline" | "species">,
) {
  if (stage === "baby") return "baby";
  if (stage === "child") return "child";
  if (stage === "teen") {
    // Two branches based on weight and care quality. Heavy or poorly cared
    // for → the "round" branch; otherwise the "tall" branch.
    const overweight = s.weight > 30;
    const neglected = s.careMistakes >= 3;
    return overweight || neglected ? "teen-round" : "teen-tall";
  }
  if (stage === "adult") {
    // 4-way fan out:
    //   adult-good : low mistakes, ideal weight, good discipline
    //   adult-mid  : middling
    //   adult-fat  : overfed / overweight
    //   adult-sad  : high mistakes / low discipline
    if (s.careMistakes >= 5 || s.discipline < 25) return "adult-sad";
    if (s.weight > 50) return "adult-fat";
    if (s.careMistakes <= 2 && s.weight <= 30 && s.discipline >= 60) return "adult-good";
    return "adult-mid";
  }
  if (stage === "senior") return s.species; // keep the adult form, just aged
  return s.species;
}

export function isDead(s: { stage: string }) {
  return s && s.stage === "dead";
}
