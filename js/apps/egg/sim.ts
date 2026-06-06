// Simulation core. `tick(state, now)` advances the world from state.lastTick to
// `now`: stat decay, the wall-clock sleep schedule, random poop/sickness rolls,
// "stat at 0 too long" → careMistakes, the attention flag, and (delegated to
// lifecycle) stage transitions + death. Pure: returns the next state + any domain
// events. Randomness is injected (default Math.random, available in-compartment —
// the mines engine's pattern) so tests are deterministic.
//
// The 30s background loop + persistence live in the app layer (pc-os/time.interval
// + pc-os/storage); this module holds none of that.

import { advanceLifecycle } from "./lifecycle.ts";
import type { EggState, EggEvent, Stage, Attention } from "./state.ts";

/** Background tick cadence — ample for stats that decay over hours. */
export const TICK_MS = 30_000;

/** Seconds per one hunger/happy point of decay, by stage (babies neediest). */
const DECAY_TABLE: Record<string, { hunger: number; happy: number }> = {
  egg: { hunger: Infinity, happy: Infinity },
  baby: { hunger: 30 * 60, happy: 45 * 60 },
  child: { hunger: 45 * 60, happy: 60 * 60 },
  teen: { hunger: 60 * 60, happy: 75 * 60 },
  adult: { hunger: 60 * 60, happy: 75 * 60 },
  senior: { hunger: 90 * 60, happy: 90 * 60 },
  dead: { hunger: Infinity, happy: Infinity },
};

/** Wall-clock sleep window per stage (start→end hour; wraps midnight). */
const SLEEP_WINDOW: Record<string, { start: number; end: number } | null> = {
  egg: null,
  baby: { start: 20, end: 9 },
  child: { start: 21, end: 8 },
  teen: { start: 22, end: 7 },
  adult: { start: 23, end: 7 },
  senior: { start: 21, end: 9 },
  dead: null,
};

/** "Ignored long enough to count against you" — careMistake accrual threshold. */
const NEGLECT_THRESHOLD_MS = 60 * 60 * 1000;

const POOP_ROLL_MS = 60_000;
const SICK_ROLL_MS = 60_000;
const POOP_PROB_BY_STAGE: Record<string, number> = {
  egg: 0,
  baby: 0.05,
  child: 0.08,
  teen: 0.06,
  adult: 0.05,
  senior: 0.04,
  dead: 0,
};

/** Advance the world to `now`. Returns the next state + emitted events. */
export function tick(state: EggState, now: number, rng: () => number = Math.random): { state: EggState; events: EggEvent[] } {
  let s: EggState = { ...state };
  const elapsedMs = Math.max(0, now - s.lastTick);
  if (elapsedMs <= 0) return { state: s, events: [] };
  const elapsedSec = elapsedMs / 1000;

  // 1. Sleep state (wall-clock hour + stage).
  s.asleep = isAsleep(s.stage, new Date(now));

  // 2. Stat decay — paused while asleep.
  if (!s.asleep) {
    const decay = DECAY_TABLE[s.stage] ?? DECAY_TABLE["adult"];
    s.hungerF = Math.max(0, s.hungerF - elapsedSec / decay.hunger);
    s.happyF = Math.max(0, s.happyF - elapsedSec / decay.happy);
  }

  // 3. Zero-stat timers + neglect → careMistake.
  if (s.hungerF <= 0) {
    if (s.hungerZeroSince == null) s.hungerZeroSince = now;
    else if (now - s.hungerZeroSince > NEGLECT_THRESHOLD_MS) { s.careMistakes += 1; s.hungerZeroSince = now; }
  } else s.hungerZeroSince = null;

  if (s.happyF <= 0) {
    if (s.happyZeroSince == null) s.happyZeroSince = now;
    else if (now - s.happyZeroSince > NEGLECT_THRESHOLD_MS) { s.careMistakes += 1; s.happyZeroSince = now; }
  } else s.happyZeroSince = null;

  // 4. Lights-on-while-asleep → ~1 mistake per 30 min of lit sleep.
  if (s.asleep && s.lightsOn && s.stage !== "egg") {
    if (rng() < elapsedMs / (30 * 60 * 1000)) s.careMistakes += 1;
  }

  // 5. Poop emission — one roll per minute.
  while (now - s.lastPoopRoll >= POOP_ROLL_MS) {
    s.lastPoopRoll += POOP_ROLL_MS;
    const p = POOP_PROB_BY_STAGE[s.stage] ?? 0;
    if (!s.asleep && rng() < p && s.poops < 4) s.poops += 1;
  }

  // 6. Sickness onset — from outstanding poops / overfeeding / neglect.
  while (now - s.lastSickRoll >= SICK_ROLL_MS) {
    s.lastSickRoll += SICK_ROLL_MS;
    if (!s.sickness && s.stage !== "egg" && s.stage !== "dead") {
      let prob = 0;
      if (s.poops >= 3) prob += 0.1;
      if (s.weight > 60) prob += 0.05;
      if (s.hungerZeroSince != null) prob += 0.05;
      if (rng() < prob) s.sickness = true;
    }
  }
  if (s.sickness) { if (s.sickSince == null) s.sickSince = now; }
  else s.sickSince = null;

  // 7. Attention flag — sick > hunger > poop > happy.
  s.attention = computeAttention(s);

  // 8. Lifecycle: stage transitions, evolution, death.
  const life = advanceLifecycle(s, now);
  s = life.state;
  s.lastTick = now;
  return { state: s, events: life.events };
}

/** What the pet needs right now, or null when content. */
export function computeAttention(s: EggState): Attention {
  if (s.stage === "egg" || s.stage === "dead") return null;
  if (s.asleep) return null;
  if (s.sickness) return "sick";
  if (s.hungerF <= 0) return "hunger";
  if (s.poops >= 2) return "poop";
  if (s.happyF <= 0) return "happy";
  return null;
}

/** Is the pet asleep at `date`'s wall-clock hour for its stage? */
export function isAsleep(stage: Stage, date: Date): boolean {
  const win = SLEEP_WINDOW[stage];
  if (!win) return false;
  const h = date.getHours();
  return win.start > win.end ? h >= win.start || h < win.end : h >= win.start && h < win.end;
}
