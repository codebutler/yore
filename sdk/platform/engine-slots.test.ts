import { expect, test } from "bun:test";
import { EngineBusyError, acquireSlot, releaseSlot } from "./emscripten-slot.ts";
import { claimEngineSlot } from "./engine-slots.ts";

test("a slot engine claims the emscripten slot until it releases it", () => {
  const doom = claimEngineSlot("First engine");
  expect(() => claimEngineSlot("Second engine")).toThrow(EngineBusyError);
  expect(() => acquireSlot("scummvm", "ScummVM")).toThrow("First engine is already running");
  doom.release();
  doom.release(); // idempotent
  const cube = claimEngineSlot("Second engine");
  cube.release();
});

test("two surfaces of one slot kind are two engines", () => {
  const first = claimEngineSlot("First engine");
  try {
    expect(() => claimEngineSlot("First engine")).toThrow(EngineBusyError);
  } finally {
    first.release();
  }
});

test("an independently held slot refuses another engine", () => {
  acquireSlot("tic80", "TIC-80");
  try {
    let error: unknown;
    try {
      claimEngineSlot("First engine");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EngineBusyError);
    expect((error as EngineBusyError).holderLabel).toBe("TIC-80");
  } finally {
    releaseSlot("tic80");
  }
});
