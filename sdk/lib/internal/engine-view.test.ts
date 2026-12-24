import { afterEach, expect, test } from "bun:test";
import { bindGamepadHost, type GamepadSnapshot } from "../../platform/gamepads.ts";
import { createEngineSound, enginePads, fitPicture } from "./engine-view.ts";

let release = () => {};
afterEach(() => {
  release();
  release = () => {};
});
const pads = (...all: GamepadSnapshot[]) => {
  release = bindGamepadHost({ snapshots: () => all });
};

test("a picture is as large as it fits, in the middle, in its shape", () => {
  expect(fitPicture(800, 600, 4 / 3)).toEqual({ left: 0, top: 0, width: 800, height: 600 });
  expect(fitPicture(1000, 600, 4 / 3)).toEqual({ left: 100, top: 0, width: 800, height: 600 });
  expect(fitPicture(800, 1000, 4 / 3)).toEqual({ left: 0, top: 200, width: 800, height: 600 });
});

test("the keyboard plays beside the first controller, or as one", () => {
  expect(enginePads(0)).toEqual([]);
  expect(enginePads(8)).toEqual([{ index: 0, buttons: 8, axes: [] }]);
  pads({ index: 0, buttons: [true, false, true], axes: [0, 0] });
  expect(enginePads(8)).toEqual([{ index: 0, buttons: 13, axes: [0, 0] }]);
});

test("a trigger that is an axis is a button too", () => {
  pads({ index: 1, buttons: [], axes: [0, 0, 0, 0, 1, 0.2] });
  expect(enginePads(0)[0]?.buttons).toBe(1 << 6);
});

test("an engine goes on where there is no sound card", () => {
  let tried = 0;
  let closed = 0;
  const sound = createEngineSound(() => ({
    play() {
      tried++;
      throw new Error("Couldn't open audio device");
    },
    close() {
      closed++;
    },
  }));
  const { error } = console;
  console.error = () => {};
  try {
    for (let at = 0; at < 3; at++) sound.play(44100, 2, new Int16Array(882));
  } finally {
    console.error = error;
  }
  // Nor is it looked for with every sound.
  expect([tried, closed]).toEqual([1, 1]);
  sound.close();
});
