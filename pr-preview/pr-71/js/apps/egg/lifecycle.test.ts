import { test, expect } from "bun:test";
import { advanceLifecycle, isDead } from "./lifecycle.ts";
import { newEggState } from "./state.ts";
import type { EggState } from "./state.ts";

const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;

function base(now: number, over: Partial<EggState> = {}): EggState {
  return { ...newEggState(now), ...over };
}

test("egg hatches into a baby after 45 min (species baby, hatch event)", () => {
  const now = 1_000_000_000;
  const s = base(now - 46 * MIN, { stage: "egg", species: "egg" });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("baby");
  expect(r.state.species).toBe("baby");
  expect(r.state.stageEnteredAt).toBe(now);
  expect(r.events).toEqual([{ type: "hatch" }]);
});

test("egg does NOT advance before its 45-min window", () => {
  const now = 1_000_000_000;
  const s = base(now - 10 * MIN, { stage: "egg" });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("egg");
  expect(r.events).toEqual([]);
});

test("teen branch: overweight or neglected → teen-round, else teen-tall", () => {
  const now = 2_000_000_000;
  const childFor = (over: Partial<EggState>): EggState =>
    base(now, { stage: "child", stageEnteredAt: now - 25 * HOUR, ...over });
  expect(advanceLifecycle(childFor({ weight: 40 }), now).state.species).toBe("teen-round");
  expect(advanceLifecycle(childFor({ careMistakes: 3 }), now).state.species).toBe("teen-round");
  expect(advanceLifecycle(childFor({ weight: 10, careMistakes: 0 }), now).state.species).toBe("teen-tall");
});

test("adult 4-way species fan-out", () => {
  const now = 3_000_000_000;
  const teenFor = (over: Partial<EggState>): EggState =>
    base(now, { stage: "teen", stageEnteredAt: now - 37 * HOUR, ...over });
  expect(advanceLifecycle(teenFor({ careMistakes: 6 }), now).state.species).toBe("adult-sad");
  expect(advanceLifecycle(teenFor({ discipline: 10 }), now).state.species).toBe("adult-sad");
  expect(advanceLifecycle(teenFor({ weight: 55, discipline: 50, careMistakes: 3 }), now).state.species).toBe("adult-fat");
  expect(advanceLifecycle(teenFor({ careMistakes: 1, weight: 20, discipline: 70 }), now).state.species).toBe("adult-good");
  expect(advanceLifecycle(teenFor({ careMistakes: 3, weight: 20, discipline: 50 }), now).state.species).toBe("adult-mid");
});

test("entering senior stamps seniorEnteredAt", () => {
  const now = 4_000_000_000;
  const s = base(now, { stage: "adult", stageEnteredAt: now - 61 * HOUR, species: "adult-mid", careMistakes: 1, weight: 20 });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("senior");
  expect(r.state.seniorEnteredAt).toBe(now);
});

test("untreated sickness past 2h is fatal", () => {
  const now = 5_000_000_000;
  const s = base(now, { stage: "adult", sickness: true, sickSince: now - 2 * HOUR - MIN });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("dead");
  expect(r.state.deathCause).toBe("sickness");
  expect(r.state.deathStageReached).toBe("adult");
  expect(r.events).toEqual([{ type: "death", cause: "sickness", stageReached: "adult" }]);
});

test("chronic neglect (8 mistakes + 1h zero hunger) → starvation", () => {
  const now = 6_000_000_000;
  const s = base(now, { stage: "child", careMistakes: 8, hungerZeroSince: now - HOUR - MIN, hungerF: 0 });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("dead");
  expect(r.state.deathCause).toBe("starvation");
});

test("senior dies of old age at the end of its window", () => {
  const now = 7_000_000_000;
  const s = base(now, { stage: "senior", seniorEnteredAt: now - 31 * HOUR, species: "adult-good" });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("dead");
  expect(r.state.deathCause).toBe("old age");
  expect(r.events).toEqual([{ type: "death", cause: "old age", stageReached: "senior" }]);
});

test("tombstone re-hatches after 10s → fresh egg + graveyard + hatch events", () => {
  const now = 8_000_000_000;
  const s = base(now - 60 * HOUR, {
    stage: "dead", deathAt: now - 11_000, deathCause: "old age", deathStageReached: "senior", species: "adult-fat",
  });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("egg");
  expect(r.state.bornAt).toBe(now);
  expect(r.events[0]).toEqual({
    type: "graveyard",
    pet: { bornAt: s.bornAt, diedAt: now - 11_000, stage: "senior", species: "adult-fat", cause: "old age" },
  });
  expect(r.events[1]).toEqual({ type: "hatch" });
});

test("tombstone holds before 10s elapse", () => {
  const now = 9_000_000_000;
  const s = base(now, { stage: "dead", deathAt: now - 3_000 });
  const r = advanceLifecycle(s, now);
  expect(r.state.stage).toBe("dead");
  expect(r.events).toEqual([]);
});

test("isDead", () => {
  expect(isDead(null)).toBe(false);
  expect(isDead(base(0, { stage: "adult" }))).toBe(false);
  expect(isDead(base(0, { stage: "dead" }))).toBe(true);
});
