// Lifecycle: stage transitions (egg→baby→child→teen→adult→senior), death from
// neglect / sickness / old age, and the auto-rehatch into a fresh egg. Called by
// sim.tick() each pass after stat decay. Pure: returns the next state plus any
// domain EggEvents (hatch jingle, death toll, graveyard record) for the app to
// act on — v1 fired these via dynamic-import side effects, impossible (and untid-
// able) inside a no-DOM compartment, so they ride an event channel instead.

import { newEggState } from "./state.ts";
import type { EggState, EggEvent, Stage } from "./state.ts";

/** Target time-in-stage under good care before advancing (computed off bornAt /
 *  stageEnteredAt so a reload after a long absence catches up). */
const STAGE_DURATION_MS: Record<string, number> = {
  egg: 45 * 60 * 1000,
  baby: 8 * 60 * 60 * 1000,
  child: 24 * 60 * 60 * 1000,
  teen: 36 * 60 * 60 * 1000,
  adult: 60 * 60 * 60 * 1000,
  senior: 30 * 60 * 60 * 1000,
};

const STAGE_ORDER: Stage[] = ["egg", "baby", "child", "teen", "adult", "senior"];

/** How long the tombstone shows before a new egg drops in. */
const TOMBSTONE_MS = 10_000;

/** Sustained-sickness window — past this an untreated pet dies. */
const FATAL_SICK_MS = 2 * 60 * 60 * 1000;

/** Cumulative careMistakes that, with current zero-stat neglect, can kill. */
const NEGLECT_DEATH_MISTAKES = 8;

/** Advance the lifecycle one tick. Returns the (possibly new) state + events. */
export function advanceLifecycle(state: EggState, now: number): { state: EggState; events: EggEvent[] } {
  const s = state;

  // Tombstone → fresh egg (record the past pet, drop a new egg).
  if (s.stage === "dead") {
    if (s.deathAt != null && now - s.deathAt >= TOMBSTONE_MS) {
      const events: EggEvent[] = [
        {
          type: "graveyard",
          pet: {
            bornAt: s.bornAt,
            diedAt: s.deathAt,
            stage: s.deathStageReached ?? "adult",
            species: s.species,
            cause: s.deathCause ?? "unknown",
          },
        },
        { type: "hatch" },
      ];
      return { state: newEggState(now), events };
    }
    return { state: s, events: [] };
  }

  // Death from neglect / sickness.
  const cause = mortalCheck(s, now);
  if (cause) {
    return {
      state: { ...s, stage: "dead", attention: null, deathCause: cause, deathAt: now, deathStageReached: s.stage },
      events: [{ type: "death", cause, stageReached: s.stage }],
    };
  }

  // Stage transitions (in order). Seniors die of old age at window's end.
  const idx = STAGE_ORDER.indexOf(s.stage);
  if (idx < 0 || idx >= STAGE_ORDER.length - 1) {
    if (s.stage === "senior") {
      const seniorEnter = s.seniorEnteredAt ?? s.bornAt;
      if (now - seniorEnter >= STAGE_DURATION_MS["senior"]) {
        return {
          state: { ...s, stage: "dead", attention: null, deathCause: "old age", deathAt: now, deathStageReached: "senior" },
          events: [{ type: "death", cause: "old age", stageReached: "senior" }],
        };
      }
    }
    return { state: s, events: [] };
  }

  const stageEntered = s.stageEnteredAt ?? s.bornAt;
  if (now - stageEntered < STAGE_DURATION_MS[s.stage]) return { state: s, events: [] };

  // Advance to the next stage, picking the species form for it.
  const nextStage = STAGE_ORDER[idx + 1];
  const nextSpecies = pickSpecies(nextStage, s);
  let next: EggState = { ...s, stage: nextStage, species: nextSpecies, stageEnteredAt: now };
  if (nextStage === "senior") next = { ...next, seniorEnteredAt: now };
  // Just hatched into a baby — a small jingle nudge.
  const events: EggEvent[] = nextStage === "baby" ? [{ type: "hatch" }] : [];
  return { state: next, events };
}

/** Has the pet died this tick from a non-aging cause? */
function mortalCheck(s: EggState, now: number): string | null {
  if (s.stage === "egg") return null;
  if (s.sickness && s.sickSince != null && now - s.sickSince > FATAL_SICK_MS) return "sickness";
  if (s.careMistakes >= NEGLECT_DEATH_MISTAKES) {
    const longZero = (t: number | null): boolean => t != null && now - t > 60 * 60 * 1000;
    if (longZero(s.hungerZeroSince)) return "starvation";
    if (longZero(s.happyZeroSince)) return "sadness";
  }
  return null;
}

/** Species form for a stage, branched on accumulated care quality. */
function pickSpecies(stage: Stage, s: EggState): string {
  if (stage === "baby") return "baby";
  if (stage === "child") return "child";
  if (stage === "teen") {
    const overweight = s.weight > 30;
    const neglected = s.careMistakes >= 3;
    return overweight || neglected ? "teen-round" : "teen-tall";
  }
  if (stage === "adult") {
    if (s.careMistakes >= 5 || s.discipline < 25) return "adult-sad";
    if (s.weight > 50) return "adult-fat";
    if (s.careMistakes <= 2 && s.weight <= 30 && s.discipline >= 60) return "adult-good";
    return "adult-mid";
  }
  if (stage === "senior") return s.species; // keep the adult form, just aged
  return s.species;
}

/** True once the pet is a tombstone. */
export function isDead(s: EggState | null): boolean {
  return s != null && s.stage === "dead";
}
