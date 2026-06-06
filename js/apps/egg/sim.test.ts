import { test, expect } from "bun:test";
import { tick, isAsleep, computeAttention, TICK_MS } from "./sim.ts";
import { newEggState, displayHunger, displayHappy } from "./state.ts";
import type { EggState } from "./state.ts";

const MIN = 60 * 1000;
const HOUR = 60 * 60 * 1000;
// A noon-local timestamp keeps a baby (sleeps 20:00→09:00) awake during decay tests.
const noon = (): number => new Date(2003, 5, 6, 12, 0, 0, 0).getTime();
const NO_RANDOM = (): number => 1; // every `rng() < prob` is false → no poop/sick/lit-sleep events

function baby(now: number, over: Partial<EggState> = {}): EggState {
  return { ...newEggState(now), stage: "baby", species: "baby", lastPoopRoll: now, lastSickRoll: now, ...over };
}

test("newEggState defaults", () => {
  const s = newEggState(42);
  expect(s.stage).toBe("egg");
  expect(s.hungerF).toBe(4);
  expect(s.happyF).toBe(4);
  expect(s.discipline).toBe(50);
  expect(s.bornAt).toBe(42);
  expect(s.lastTick).toBe(42);
});

test("display accessors floor + clamp to 0–4", () => {
  expect(displayHunger(newEggState(0))).toBe(4);
  expect(displayHunger({ ...newEggState(0), hungerF: 2.9 })).toBe(2);
  expect(displayHunger({ ...newEggState(0), hungerF: -1 })).toBe(0);
  expect(displayHappy({ ...newEggState(0), happyF: 7 })).toBe(4);
});

test("TICK_MS is 30s", () => { expect(TICK_MS).toBe(30_000); });

test("isAsleep wraps midnight (baby 20:00→09:00)", () => {
  expect(isAsleep("baby", new Date(2003, 5, 6, 22, 0))).toBe(true);  // 22:00 → asleep
  expect(isAsleep("baby", new Date(2003, 5, 6, 3, 0))).toBe(true);   // 03:00 → asleep
  expect(isAsleep("baby", new Date(2003, 5, 6, 12, 0))).toBe(false); // noon → awake
  expect(isAsleep("baby", new Date(2003, 5, 6, 9, 0))).toBe(false);  // 09:00 boundary → awake
  expect(isAsleep("egg", new Date(2003, 5, 6, 3, 0))).toBe(false);   // eggs never sleep
});

test("computeAttention priority: sick > hunger > poop > happy", () => {
  const a = (over: Partial<EggState>): ReturnType<typeof computeAttention> =>
    computeAttention(baby(0, { hungerF: 2, happyF: 2, poops: 0, ...over }));
  expect(a({ sickness: true, hungerF: 0, poops: 3 })).toBe("sick");
  expect(a({ hungerF: 0, poops: 3 })).toBe("hunger");
  expect(a({ poops: 2 })).toBe("poop");
  expect(a({ happyF: 0 })).toBe("happy");
  expect(a({})).toBe(null);
  expect(computeAttention(baby(0, { stage: "egg" }))).toBe(null);
  expect(computeAttention(baby(0, { asleep: true, hungerF: 0 }))).toBe(null);
});

test("hunger decays one point per 30 min for a baby (awake)", () => {
  const now = noon();
  const s = baby(now - 30 * MIN, { hungerF: 4, happyF: 4 });
  const r = tick(s, now, NO_RANDOM);
  expect(r.state.hungerF).toBeCloseTo(3, 5);
  expect(r.state.lastTick).toBe(now);
});

test("eggs do not decay", () => {
  const now = noon();
  const s = { ...newEggState(now - 60 * MIN), lastPoopRoll: now, lastSickRoll: now };
  const r = tick(s, now, NO_RANDOM);
  expect(r.state.hungerF).toBe(4);
  expect(r.state.happyF).toBe(4);
});

test("no decay while asleep", () => {
  const night = new Date(2003, 5, 6, 23, 30, 0).getTime();
  const s = baby(night - 30 * MIN, { hungerF: 4 });
  const r = tick(s, night, NO_RANDOM);
  expect(r.state.asleep).toBe(true);
  expect(r.state.hungerF).toBe(4);
});

test("zero hunger longer than 1h accrues a careMistake (and re-arms)", () => {
  const now = noon();
  const s = baby(now - 1000, { hungerF: 0, hungerZeroSince: now - HOUR - MIN, careMistakes: 0 });
  const r = tick(s, now, NO_RANDOM);
  expect(r.state.careMistakes).toBe(1);
  expect(r.state.hungerZeroSince).toBe(now);
});

test("a forced poop roll (rng→0) emits a poop while awake", () => {
  const now = noon();
  const s = baby(now - 1000, { lastPoopRoll: now - 60_000, poops: 0, hungerF: 4, happyF: 4 });
  const r = tick(s, now, () => 0); // rng()<prob true → poop; sickness also rolls but needs poops>=3/weight/neglect
  expect(r.state.poops).toBe(1);
});

test("tick propagates lifecycle events (egg→baby hatch through tick)", () => {
  const now = noon();
  const s = { ...newEggState(now - 46 * MIN), lastPoopRoll: now, lastSickRoll: now };
  const r = tick(s, now, NO_RANDOM);
  expect(r.state.stage).toBe("baby");
  expect(r.events).toEqual([{ type: "hatch" }]);
});

test("elapsed <= 0 is a no-op", () => {
  const now = noon();
  const s = baby(now, { hungerF: 3 });
  const r = tick(s, now, NO_RANDOM);
  expect(r.state.hungerF).toBe(3);
  expect(r.events).toEqual([]);
});
