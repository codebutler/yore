import { test, expect } from "bun:test";
import { applyMeal, applySnack, applyLights, applyMedicine, applyClean, applyAcknowledge, applyDiscipline, applyAction } from "./actions.ts";
import { newEggState } from "./state.ts";
import type { EggState } from "./state.ts";

function pet(over: Partial<EggState> = {}): EggState {
  return { ...newEggState(0), stage: "adult", species: "adult-mid", ...over };
}

test("meal feeds (+2 hunger, +1 weight) and clears hunger attention", () => {
  const r = applyMeal(pet({ hungerF: 1, weight: 20, attention: "hunger", hungerZeroSince: 5 }));
  expect(r.hungerF).toBe(3);
  expect(r.weight).toBe(21);
  expect(r.attention).toBe(null);
  expect(r.hungerZeroSince).toBe(null);
});

test("meal refused when full → careMistake, stats unchanged", () => {
  const r = applyMeal(pet({ hungerF: 4, weight: 20, careMistakes: 0 }));
  expect(r.careMistakes).toBe(1);
  expect(r.weight).toBe(20);
});

test("meal/snack/discipline are no-ops while asleep / egg / dead", () => {
  const asleep = pet({ asleep: true, hungerF: 1 });
  expect(applyMeal(asleep)).toBe(asleep);
  expect(applySnack(asleep)).toBe(asleep);
  expect(applyDiscipline(asleep)).toBe(asleep);
  const egg = newEggState(0);
  expect(applyMeal(egg)).toBe(egg);
});

test("snack: +1 happy, +2 weight, -2 discipline", () => {
  const r = applySnack(pet({ happyF: 1, weight: 20, discipline: 50 }));
  expect(r.happyF).toBe(2);
  expect(r.weight).toBe(22);
  expect(r.discipline).toBe(48);
});

test("lights toggle", () => {
  expect(applyLights(pet({ lightsOn: true })).lightsOn).toBe(false);
  expect(applyLights(pet({ lightsOn: false })).lightsOn).toBe(true);
  const egg = newEggState(0);
  expect(applyLights(egg)).toBe(egg);
});

test("medicine cures on a successful roll (rng<0.6), not on a failed one", () => {
  const sick = pet({ sickness: true, sickSince: 100, attention: "sick" });
  const cured = applyMedicine(sick, () => 0.1);
  expect(cured.sickness).toBe(false);
  expect(cured.sickSince).toBe(null);
  expect(cured.attention).toBe(null);
  expect(applyMedicine(sick, () => 0.9).sickness).toBe(true);
  // no-op when not sick
  const well = pet({ sickness: false });
  expect(applyMedicine(well, () => 0)).toBe(well);
});

test("clean flushes one poop and clears poop attention at the last pile", () => {
  const r2 = applyClean(pet({ poops: 2, attention: "poop" }));
  expect(r2.poops).toBe(1);
  expect(r2.attention).toBe("poop"); // still 1 left
  const r1 = applyClean(pet({ poops: 1, attention: "poop" }));
  expect(r1.poops).toBe(0);
  expect(r1.attention).toBe(null);
  const none = pet({ poops: 0 });
  expect(applyClean(none)).toBe(none);
});

test("acknowledge clears the attention flag only", () => {
  expect(applyAcknowledge(pet({ attention: "happy" })).attention).toBe(null);
  const content = pet({ attention: null });
  expect(applyAcknowledge(content)).toBe(content);
});

test("discipline: +5 when not needy, -10 + mistake when it had a real need", () => {
  const calm = applyDiscipline(pet({ attention: null, discipline: 50 }));
  expect(calm.discipline).toBe(55);
  const misread = applyDiscipline(pet({ attention: "hunger", discipline: 50, careMistakes: 0 }));
  expect(misread.discipline).toBe(40);
  expect(misread.careMistakes).toBe(1);
});

test("applyAction dispatches by id", () => {
  expect(applyAction(pet({ lightsOn: true }), "light").lightsOn).toBe(false);
  expect(applyAction(pet({ poops: 1 }), "clean").poops).toBe(0);
});
