// Simulation core.
//
// One pure-ish function, `tick(state, now)`, advances the world from
// `state.lastTick` up to `now`. It handles:
//   - stat decay (hunger, happy) based on stage + sleep state
//   - sleep schedule (asleep flag derived from wall-clock hour)
//   - poop emission (random; gated by stage)
//   - sickness onset (from neglect / overfeeding / unflushed poop)
//   - "stat has been 0 too long" → careMistake accumulation
//   - attention flag (what the pet wants right now)
//   - lifecycle stage transitions + death (delegated to lifecycle.js)
//
// `ensureSimRunning()` starts a 30s background setInterval that calls
// tick on the live state and persists. Idempotent.
//
// `runTickNow()` is what the UI calls when the window opens so the LCD
// reflects current-time state before the user sees it.

import { getState, setState, hasState, type EggState } from "./state.ts";
import { advanceLifecycle } from "./lifecycle.ts";

// Tick cadence for the background loop. Every 30s is more than enough
// granularity for stats that decay over hours, and is cheap on battery.
const TICK_MS = 30_000;

// Per-stage decay tuning: how many seconds it takes one hunger / happy
// point to tick down. Babies are needier; senior pets are more stable.
const DECAY_TABLE: Record<string, { hunger: number; happy: number }> = {
  egg: { hunger: Infinity, happy: Infinity }, // eggs don't decay
  baby: { hunger: 30 * 60, happy: 45 * 60 }, // 30/45 min per point
  child: { hunger: 45 * 60, happy: 60 * 60 },
  teen: { hunger: 60 * 60, happy: 75 * 60 },
  adult: { hunger: 60 * 60, happy: 75 * 60 },
  senior: { hunger: 90 * 60, happy: 90 * 60 },
  dead: { hunger: Infinity, happy: Infinity },
};

// Pet wall-clock sleep window: roughly bedtime → morning.
// Babies sleep more (longer window); adults less.
const SLEEP_WINDOW: Record<string, { start: number; end: number } | null> = {
  egg: null, // no sleep concept
  baby: { start: 20, end: 9 }, // 20:00 → 09:00
  child: { start: 21, end: 8 },
  teen: { start: 22, end: 7 },
  adult: { start: 23, end: 7 },
  senior: { start: 21, end: 9 },
  dead: null,
};

// Thresholds for "the pet's been ignored long enough that this counts
// against you" — used when accumulating careMistakes.
const NEGLECT_THRESHOLD_MS = 60 * 60 * 1000; // 1 h at 0

// Poop / sick random rolls, gated so we only check once per minute and
// the probability is calibrated for that cadence.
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

let intervalId: number | null = null;

// ── public API ─────────────────────────────────────────────────────────

export function ensureSimRunning() {
  if (intervalId != null) return;
  intervalId = setInterval(() => {
    if (!hasState()) return;
    runTickNow();
  }, TICK_MS);
}

export function stopSim() {
  if (intervalId != null) clearInterval(intervalId);
  intervalId = null;
}

// Single tick on the live state, persisted via setState.
export function runTickNow() {
  const s = getState();
  if (!s) return;
  setState(tick(s, Date.now()) as EggState);
}

// ── tick ───────────────────────────────────────────────────────────────

// Pure-ish: returns the next state. (We allow mutating subscribers
// downstream of setState, but tick itself doesn't reach out.)
export function tick(state: EggState | null, now: number): EggState | null {
  if (!state) return state;
  let s: EggState = { ...state };
  const elapsedMs = Math.max(0, now - s.lastTick);
  if (elapsedMs <= 0) return s;
  const elapsedSec = elapsedMs / 1000;

  // 1. Sleep state (derived from wall-clock + stage)
  s.asleep = isAsleep(s.stage, new Date(now));

  // 2. Stat decay — paused while asleep
  if (!s.asleep) {
    const decay = DECAY_TABLE[s.stage] || DECAY_TABLE.adult;
    s.hungerF = Math.max(0, s.hungerF - elapsedSec / decay.hunger);
    s.happyF = Math.max(0, s.happyF - elapsedSec / decay.happy);
  }

  // 3. Zero-stat timers + neglect → careMistake.
  if (s.hungerF <= 0) {
    if (s.hungerZeroSince == null) s.hungerZeroSince = now;
    else if (now - s.hungerZeroSince > NEGLECT_THRESHOLD_MS) {
      s.careMistakes += 1;
      s.hungerZeroSince = now; // re-arm; counts again next hour
    }
  } else s.hungerZeroSince = null;

  if (s.happyF <= 0) {
    if (s.happyZeroSince == null) s.happyZeroSince = now;
    else if (now - s.happyZeroSince > NEGLECT_THRESHOLD_MS) {
      s.careMistakes += 1;
      s.happyZeroSince = now;
    }
  } else s.happyZeroSince = null;

  // 4. Lights-on-while-asleep → mistake every hour.
  if (s.asleep && s.lightsOn && s.stage !== "egg") {
    // Cheap approximation: 1 mistake per ~30 min of lit sleep. We don't
    // need millisecond accuracy here.
    if (Math.random() < elapsedMs / (30 * 60 * 1000)) s.careMistakes += 1;
  }

  // 5. Poop emission. One roll per minute (POOP_ROLL_MS).
  while (now - s.lastPoopRoll >= POOP_ROLL_MS) {
    s.lastPoopRoll += POOP_ROLL_MS;
    const p = POOP_PROB_BY_STAGE[s.stage] || 0;
    if (!s.asleep && Math.random() < p && s.poops < 4) s.poops += 1;
  }

  // 6. Sickness onset. Multiple paths in:
  //    - 3+ outstanding poops
  //    - overfed (weight > 60)
  //    - extended neglect
  while (now - s.lastSickRoll >= SICK_ROLL_MS) {
    s.lastSickRoll += SICK_ROLL_MS;
    if (!s.sickness && s.stage !== "egg" && s.stage !== "dead") {
      let prob = 0;
      if (s.poops >= 3) prob += 0.1;
      if (s.weight > 60) prob += 0.05;
      if (s.hungerZeroSince != null) prob += 0.05;
      if (Math.random() < prob) s.sickness = true;
    }
  }
  if (s.sickness) {
    if (s.sickSince == null) s.sickSince = now;
  } else {
    s.sickSince = null;
  }

  // 7. Attention flag — priority order: sick > hunger > happy > poop.
  s.attention = computeAttention(s);

  // 8. Lifecycle: stage transitions, evolution, death-from-neglect.
  s = advanceLifecycle(s, now);

  s.lastTick = now;
  return s;
}

// What does the pet need right now? Single string for the dock badge and
// the in-LCD "!" indicator. Returns null when content.
function computeAttention(
  s: Pick<EggState, "stage" | "asleep" | "sickness" | "hungerF" | "poops" | "happyF">,
) {
  if (s.stage === "egg" || s.stage === "dead") return null;
  if (s.asleep) return null;
  if (s.sickness) return "sick";
  if (s.hungerF <= 0) return "hunger";
  if (s.poops >= 2) return "poop";
  if (s.happyF <= 0) return "happy";
  return null;
}

function isAsleep(stage: string, date: Date) {
  const win = SLEEP_WINDOW[stage];
  if (!win) return false;
  const h = date.getHours();
  // Window wraps midnight when start > end.
  return win.start > win.end ? h >= win.start || h < win.end : h >= win.start && h < win.end;
}

// Exposed for tests / dev tooling — not used by the runtime.
export { isAsleep, computeAttention };
