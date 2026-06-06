import { test, expect } from "bun:test";
import { spriteFor, ICONS, SPR_POOP, SPR_EGG_A, SPR_TOMB, SPR_SICK, SPR_SLEEP_A } from "./sprites.ts";
import { newEggState } from "./state.ts";
import type { EggState } from "./state.ts";

function pet(over: Partial<EggState>): EggState {
  return { ...newEggState(0), ...over };
}

test("creature sprites are 16×16", () => {
  const s = SPR_EGG_A;
  expect(s.length).toBe(16);
  expect(s.every((row) => row.length === 16)).toBe(true);
});

test("icon strip: 8 icons, each a 6×6 glyph", () => {
  expect(ICONS.length).toBe(8);
  for (const ic of ICONS) {
    expect(ic.icon.length).toBe(6);
    expect(ic.icon.every((row) => row.length === 6)).toBe(true);
  }
});

test("poop sprite is 8 wide", () => {
  expect(SPR_POOP[0].length).toBe(8);
});

test("spriteFor: dead → tombstone (both frames)", () => {
  const f = spriteFor(pet({ stage: "dead" }));
  expect(f.a).toBe(SPR_TOMB);
  expect(f.b).toBe(SPR_TOMB);
});

test("spriteFor: state overrides win — asleep & sick beat the stage sprite", () => {
  expect(spriteFor(pet({ stage: "adult", asleep: true })).a).toBe(SPR_SLEEP_A);
  expect(spriteFor(pet({ stage: "adult", sickness: true })).a).toBe(SPR_SICK);
  // dead beats asleep/sick
  expect(spriteFor(pet({ stage: "dead", asleep: true, sickness: true })).a).toBe(SPR_TOMB);
});

test("spriteFor: egg stage → egg sprite", () => {
  expect(spriteFor(pet({ stage: "egg" })).a).toBe(SPR_EGG_A);
});

test("spriteFor: teen + adult species branch to distinct sprites", () => {
  const round = spriteFor(pet({ stage: "teen", species: "teen-round" }));
  const tall = spriteFor(pet({ stage: "teen", species: "teen-tall" }));
  expect(round.a).not.toBe(tall.a);

  const fat = spriteFor(pet({ stage: "adult", species: "adult-fat" }));
  const sad = spriteFor(pet({ stage: "adult", species: "adult-sad" }));
  const mid = spriteFor(pet({ stage: "adult", species: "adult-mid" }));
  const good = spriteFor(pet({ stage: "adult", species: "adult-good" }));
  const all = [fat.a, sad.a, mid.a, good.a];
  expect(new Set(all).size).toBe(4); // all four adult forms distinct
});
