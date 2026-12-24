import { expect, test } from "bun:test";
import type { RawInputSample } from "../../sdk/platform/input.ts";
import { observeInput } from "./observed-input.ts";

function rig() {
  const heard: RawInputSample[] = [];
  const observed = observeInput({ background: (x) => x > 100, inText: () => false });
  observed.observers.onInput((sample) => heard.push(sample));
  const say = (kind: number, given: Record<number, number>) => {
    const values = new Float64Array(20);
    values[0] = kind;
    for (const [slot, value] of Object.entries(given)) values[Number(slot)] = value;
    observed.event({ values });
  };
  const phases = () =>
    heard.splice(0).flatMap((each) => (each.type === "pointer" ? [each.sample.phase] : []));
  return { say, heard, phases };
}

test("a press that stays where it is becomes a click, and one that strays does not", () => {
  const { say, phases } = rig();
  say(3, { 2: 200, 3: 50, 4: 1 });
  say(2, { 2: 202, 3: 51, 5: 1 });
  say(4, { 2: 202, 3: 51, 4: 1 });
  expect(phases()).toEqual(["down", "move", "up", "click"]);
  say(3, { 2: 200, 3: 50, 4: 1 });
  say(2, { 2: 240, 3: 50, 5: 1 });
  say(2, { 2: 200, 3: 50, 5: 1 });
  say(4, { 2: 200, 3: 50, 4: 1 });
  expect(phases()).toEqual(["down", "move", "move", "up"]);
});

test("the pointer says which buttons are held, as a browser does, and whether it is on the desktop", () => {
  const { say, heard } = rig();
  say(3, { 2: 200, 3: 50, 4: 3 });
  say(2, { 2: 50, 3: 50, 5: 4, 6: -150 });
  const samples = heard.flatMap((each) => (each.type === "pointer" ? [each] : []));
  expect(samples.map(({ sample }) => [sample.button, sample.buttons, sample.overChrome])).toEqual([
    [2, 2, false],
    [-1, 2, true],
  ]);
  expect(samples[1]?.movementX).toBe(-150);
  heard.length = 0;
  // Back and forward are buttons of their own, not the first.
  say(3, { 2: 200, 3: 50, 4: 4 });
  say(2, { 2: 201, 3: 50, 5: 8 | 16 });
  expect(
    heard.flatMap((each) =>
      each.type === "pointer" ? [[each.sample.button, each.sample.buttons]] : [],
    ),
  ).toEqual([
    [3, 10],
    [-1, 24],
  ]);
});

test("a finger is told as a touch, with how far it went", () => {
  const { say, heard } = rig();
  const finger = (phase: number, x: number) => {
    say(39, { 2: x, 3: 5, 4: phase, 5: 2 });
  };
  finger(1, 10);
  finger(2, 14);
  finger(3, 14);
  expect(heard.map((sample) => sample.type)).toEqual([
    "touch-start",
    "pointer",
    "pointer",
    "pointer",
  ]);
  expect(heard[2]).toMatchObject({
    movementX: 4,
    sample: { phase: "move", pointerType: "touch", pointerId: 2, buttons: 1 },
  });
  expect(heard[3]).toMatchObject({ sample: { phase: "up", buttons: 0 } });
});
