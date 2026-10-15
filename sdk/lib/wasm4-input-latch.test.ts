import { expect, test } from "bun:test";
import { Wasm4InputLatch } from "./wasm4-input-latch.ts";

test("short keyboard and mouse presses survive one WASM-4 cartridge tick", () => {
  const input = new Wasm4InputLatch();
  input.update([1, 0, 0, 0], 22, 33, 1);
  input.update([0, 0, 0, 0], 22, 33, 0);
  expect(input.sample()).toEqual({
    gamepads: [1, 0, 0, 0],
    x: 22,
    y: 33,
    buttons: 1,
  });
  expect(input.sample()).toEqual({
    gamepads: [0, 0, 0, 0],
    x: 22,
    y: 33,
    buttons: 0,
  });
});
