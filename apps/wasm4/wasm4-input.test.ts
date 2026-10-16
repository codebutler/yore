import { expect, test } from "bun:test";
import { wasm4Gamepads, wasm4Key } from "./wasm4-input.ts";

test("WASM-4 maps directional and action keys for three players", () => {
  expect(wasm4Key("ArrowLeft")).toEqual({ player: 0, button: 16 });
  expect(wasm4Key("KeyZ")).toEqual({ player: 0, button: 2 });
  expect(wasm4Key("KeyD")).toEqual({ player: 1, button: 128 });
  expect(wasm4Key("Numpad8")).toEqual({ player: 2, button: 64 });
  expect(wasm4Key("Escape")).toBeNull();
});

test("WASM-4 combines standard controller face buttons, d-pad and axes", () => {
  const buttons = Array.from({ length: 17 }, () => false);
  buttons[0] = true;
  buttons[12] = true;
  expect(wasm4Gamepads([{ index: 0, buttons, axes: [-0.8, 0.9] }])).toEqual([
    1 | 64 | 128 | 16,
    0,
    0,
    0,
  ]);
  buttons.fill(false);
  buttons[2] = true;
  expect(wasm4Gamepads([{ index: 5, buttons, axes: [] }])).toEqual([0, 2, 0, 0]);
});
