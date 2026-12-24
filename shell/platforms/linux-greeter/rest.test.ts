import { expect, test } from "bun:test";
import { createLoginRest } from "./rest.ts";

/** An event of the window's: its kind, and the slots it needs. */
const event = (kind: number, slots: Readonly<Record<number, number>> = {}) => {
  const values = Array.from({ length: 16 }, () => 0);
  values[0] = kind;
  for (const [slot, value] of Object.entries(slots)) values[Number(slot)] = value;
  return values;
};

function rig() {
  let at = 0;
  let lit = true;
  const rest = createLoginRest({
    sleep(dark) {
      lit = !dark;
    },
    isLit: () => lit,
    now: () => at,
  });
  return {
    rest,
    isLit: () => lit,
    wait: (minutes: number) => {
      at += minutes * 60_000;
      rest.look();
    },
  };
}

test("the screens go off after ten minutes, and the key that lights them types nothing", () => {
  const { rest, isLit, wait } = rig();
  wait(9);
  expect(rest.take(event(6, { 13: 30 }))).toBe(false);
  wait(9);
  expect(isLit()).toBe(true);
  wait(1);
  expect(isLit()).toBe(false);
  expect(rest.take(event(6, { 13: 30 }))).toBe(true);
  expect(isLit()).toBe(true);
  // Its text, its repeats and its going up are spent too.
  expect(rest.take(event(8))).toBe(true);
  expect(rest.take(event(6, { 13: 30, 9: 1 }))).toBe(true);
  expect(rest.take(event(8))).toBe(true);
  expect(rest.take(event(7, { 13: 30 }))).toBe(true);
  // The next is the first letter.
  expect(rest.take(event(6, { 13: 30 }))).toBe(false);
  expect(rest.take(event(8))).toBe(false);
});

test("a press that lights them presses nothing", () => {
  const { rest, wait } = rig();
  wait(11);
  expect(rest.take(event(3, { 4: 1 }))).toBe(true);
  expect(rest.take(event(4, { 4: 1 }))).toBe(true);
  expect(rest.take(event(3, { 4: 1 }))).toBe(false);
  expect(rest.take(event(4, { 4: 1 }))).toBe(false);
});
